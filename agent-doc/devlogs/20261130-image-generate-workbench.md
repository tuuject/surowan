# Surowan - 20261130 图片生成页改版与分辨率意图

## 背景

用户在 Admin Panel 的 `/image-generate` 页上用 Agentation 标了 6 条意见（视口 1864×907）：

1. 参考图和提示词素材在桌面视图要左右排。
2. 添加提示词素材后，文本框里看不到它在哪里被引用、在哪里展开。
3. 质量下拉不随所选模型实际支持的档位变化。
4. 缺少分辨率选择；模型要的是抽象数字（像素）时，界面上要给 1K/2K/4K 这种档位，按比例自动换算。
5. 参考图和两个按钮应上下排，按钮用 solid 风格。
6. 参考图不要排成一行，要排成 2×4。

改动前的状态：

- 提示词素材走勾选制：点 Tag 加进 `promptRefs` 状态，请求时作为 `prompt_refs` 发出，服务端把 `{{prompt:id}}` 追加到提示词末尾。用户在文本框里看不到引用的位置。
- 质量下拉写死 `['auto', 'low', 'medium', 'high']`。`/api/image/status` 返回的模型对象里其实已经带有 `capabilities`，只是前端类型只声明了 `id` 和 `name`。
- 图片核心只有两个生成意图：`aspectRatio` 和 `resolution`。后者其实是**质量**，映射到上游的 `quality`。核心注释明确写着像素尺寸这类厂商概念应留在 adapter 的 `extendedData` 里。
- 「默认（唯一模型）」选项发送空的 `model_id`。`generationCreateSchema` 要求 `modelId` 至少 1 个字符，所以选它必然 400。

调研 OpenRouter 公共目录 `GET /api/v1/images/models/{id}/endpoints`（2026-11-30，共 68 个出图模型）后，确认分辨率有两种形态：

- `supported_parameters.resolution` 是枚举（`512`、`768`、`1K`、`1.5K`、`2K`、`4K`），由厂商自己换算像素，并与 `aspect_ratio` 组合。例：gemini-3-pro-image `["1K","2K","4K"]`，seedream-5-0-pro `["1K","1.5K","2K"]`，flux-3-image `["768","1K","1.5K","2K","4K"]`。
- `supported_parameters.size` 是 `{"type":"boolean"}`，请求里写 `"WIDTHxHEIGHT"`。文档说明：接受显式像素的厂商以像素为准，同时发来不一致的 `aspect_ratio` 或 `resolution` 时返回 400。例：minimax-h3-image、meta muse-image、riverflow-v2.6-pro。

所以第 4 条需要在核心里新增第三个意图。这一点用户在反馈里已经提出了需求。

任务按用户要求用 Orca 编排：子任务交给 pi 完成（`magpie/auto/deepseek-v4.1-flash`，思考强度 max），后端与前端两路并行，契约事先固定；之后派文档任务，最后用 open-code-review 审阅。

## 主要变更

### 1. 核心：`outputSize` 意图与能力声明

`packages/image-service/src/contracts.ts` 新增词汇表 `outputSizes`（`auto`、`512`、`768`、`1K`、`1.5K`、`2K`、`4K`）和 `sizeControls`（`none`、`resolution`、`pixels`）。模型能力增加两个可选字段 `sizeControl` 与 `outputSizes`：缺省时视为 `none` / `['auto']`，所以磁盘上的旧配置和已存快照不需要迁移。`generationCreateSchema` 增加 `outputSize`（默认 `auto`）。`assertGenerationFitsCapability` 拒绝模型没有声明的档位，并把原来写错的「分辨率档位」报错改成「质量档位」。

像素换算放在独立的纯函数里。档位表示面积，按比例拆分后对齐到 16 像素：

```ts
// packages/image-service/src/size.ts
export function pixelSizeFor(
  outputSize: OutputSize,
  aspectRatio: AspectRatio,
): { width: number; height: number } | null {
  if (outputSize === 'auto') {
    return null;
  }
  const base = baseEdges[outputSize];
  const root = Math.sqrt(ratioOf[aspectRatio]);
  return {
    width: Math.round((base * root) / 16) * 16,
    height: Math.round(base / root / 16) * 16,
  };
}
```

固定用例：1K 1:1 → 1024×1024，2K 16:9 → 2736×1536，1K 3:2 → 1248×832，4K 9:16 → 3072×5456。

### 2. OpenRouter adapter v3

`buildImageRequestBody` 根据模型的 `sizeControl` 分支。像素模型只发 `size`，不发 `aspect_ratio`；`resolution` 加入保留键，`extendedData` 不能覆盖它：

```ts
// packages/image-service/src/openrouter.ts
  const sizeControl = effectiveSizeControl(invocation.model.capabilities);
  if (sizeControl === 'pixels' && invocation.outputSize !== 'auto') {
    // Explicit pixels are authoritative: a mismatched aspect_ratio would be a 400.
    const pixels = pixelSizeFor(invocation.outputSize, invocation.aspectRatio);
    if (pixels !== null) {
      body.size = `${pixels.width}x${pixels.height}`;
    }
  } else {
    if (invocation.aspectRatio !== 'auto') {
      body.aspect_ratio = invocation.aspectRatio;
    }
    if (sizeControl === 'resolution' && invocation.outputSize !== 'auto') {
      body.resolution = invocation.outputSize;
    }
  }
```

`ADAPTER_VERSION` 从 2 升到 3。`requestSemantics.adapterVersion` 只在类型声明里被读取（类型放宽为 `1 | 2 | 3`），没有任何代码按它分支，回放也不受影响。worker 构造调用时传入 `snapshot.authored.outputSize ?? 'auto'`，旧快照照常执行。

### 3. 模型目录映射、配置 schema 与 HTTP 入口

`src/platform/image-models.ts` 的目录校验接受 `resolution` 枚举，`size` 按 `Type.Unknown()` 处理：只看是否存在，形状不合预期也不会让整份目录校验失败。新端点总会写出这两个字段：

```ts
// src/platform/image-models.ts
  const resolution = parameters.resolution?.values;
  if (resolution !== undefined) {
    const listed = outputSizes.filter((size) => size !== 'auto' && resolution.includes(size));
    if (listed.length > 0) {
      return { sizeControl: 'resolution', outputSizes: ['auto', ...listed] };
    }
  }
  if (parameters.size !== undefined) {
    return { sizeControl: 'pixels', outputSizes: ['auto', '1K', '2K', '4K'] };
  }
  return { sizeControl: 'none', outputSizes: ['auto'] };
```

词汇表之外的档位（如 `8K`）直接丢弃。`src/platform/config/schema.ts` 的图片模型能力增加两个可选字段，仍保持 `additionalProperties: false`。`src/ingress/admin/image.ts` 的 `parseGenerationBody` 读取 `output_size`。`prompt_refs` 是已写进文档的公开 HTTP 字段，予以保留，只是面板不再发送它。Agent 的 `image_generate` 工具这次没有加分辨率参数，`agent-doc/telegram-agent-flow.md` 已注明。

### 4. 生成页：引用以标签形式显示在文本框内

点提示词素材的 Tag 与点参考图一样，把 token 插到光标处，提示词文本成为两类引用唯一的数据来源：

```tsx
// apps/admin-next/src/pages/image-generate.tsx
  const insertImageRef = (asset: { readonly id: string }) => {
    insertRef.current?.insertAtCursor(refToken('image', asset.id));
  };
  const insertPromptRef = (asset: { readonly id: string }) => {
    insertRef.current?.insertAtCursor(refToken('prompt', asset.id));
  };
```

`apps/admin-next/src/components/image-generate/ref-chips.tsx` 是一个 CodeMirror `ViewPlugin`。它用 `Decoration.replace` 把 `{{prompt:id}}` 显示为「提示词：名称」，把 `{{image:id}}` 显示为「图 N：名称」，并把同一组装饰注册为 `EditorView.atomicRanges`，于是光标移动和退格都把整个 token 当成一个单位。文档里存的仍是原始 token。`MarkdownInput` 只新增了一个通用的 `extensions` 属性，不知道图片的存在。

新增 `referenced-prompts.tsx`：文本框下方逐个列出被引用的提示词素材及其正文。正文默认显示 3 行，是否需要「展开」由实际溢出决定，测量放在 React 19 的 ref 回调里，不用 `useEffect`：

```tsx
// apps/admin-next/src/components/image-generate/referenced-prompts.tsx
  const measure = useCallback((node: HTMLParagraphElement | null): (() => void) | undefined => {
    if (node === null) {
      return undefined;
    }
    const update = () => setOverflowing(node.scrollHeight > node.clientHeight + 1);
    update();
    const observer = new ResizeObserver(update);
    observer.observe(node);
    return () => observer.disconnect();
  }, []);
```

### 5. 生成页：参数随模型能力变化

`ImageModelInfo` 加上 `capabilities`。生效模型取选中的模型，未选中时取第一个，「默认（唯一模型）」选项随之删除。比例、质量、分辨率的选项都来自模型能力，数量受 `maxOutputs` 限制。切换模型后，原来的选值不在新模型的列表里时，在渲染时就地回退：优先回退到 `auto`，模型没有列出 `auto` 时取第一项。这一点来自审阅意见，详见第 7 节。

```tsx
// apps/admin-next/src/pages/image-generate.tsx
function effectiveOption(options: readonly string[], stored: string): string {
  if (options.includes(stored)) {
    return stored;
  }
  return options.includes('auto') ? 'auto' : (options[0] ?? 'auto');
}
```

质量只有 `auto` 一项时隐藏该字段；`sizeControl` 为 `none` 时不显示分辨率字段。像素模型的每个选项会写出当前比例下的像素，例如「2K（2736 × 1536）」。这里用 `apps/admin-next/src/lib/image-size.ts` 里的前端镜像实现计算，`test/image/pixel-size-parity.test.ts` 逐个比较「每个档位 × 每个比例」的结果，防止前后端算法漂移。生成详情页的「比例、质量与分辨率」同步显示档位，`auto` 显示为本地化文字。

### 6. 生成页：布局

- 参考图与提示词素材外层包一个 `containerType: inline-size` 的容器。卡片内宽达到 720px 以上时两栏并排，窄时上下堆叠。
- 最近 8 张参考图排成 4 列网格，网格限宽 `28rem`。桌面上每格约 106px，手机上占满整列（约 73px）。「更多」「上传参考图」两个按钮放到网格下方，改为 `variant="solid" color="secondary"`。
- 操作行先放「解析预览」，主操作「生成」放在最后。
- 编辑器占位符只保留「描述要生成的画面」，去掉了 token 语法说明。

截图走查发现一个早就存在的问题：页面上 6 处缩略图用的是 `aspectRatio: 'square'`。Koi 的 Panda 预设没有这个 token，生成的规则是空的 `.asp_square { }`，计算出的 `aspect-ratio` 是 `auto`，竖图因此被拉得又高又乱。现在全部改为 `aspectRatio: '1'`。

### 7. 审阅

open-code-review 在工作区模式下审阅了 27 个文件，提出 2 条意见，都已核实并修复：

- **中**：比例和质量回退写死为 `auto`。核心 schema 允许能力列表不含 `auto`，`agent-doc/configuration.md` 示例里的质量就是 `["low","medium","high"]`。用脚本调用 `assertGenerationFitsCapability` 复现：比例 `auto` 被拒，报「模型不支持画面比例 auto」；质量同理，报「模型不支持质量档位 auto」。修法见第 5 节的 `effectiveOption`。
- **低**：展开按钮按「超过 100 个字符」判断。卡片宽 24rem 时，不到 100 字的中文正文也可能超过 3 行而无法展开。修法是改为按实际溢出判断（见第 4 节）。

### 8. 文档与截图

- 更新了中英文 `configuration/image.md`（`sizeControl` 与 `outputSizes` 的取值、缺省值，以及旧模型需要重新添加），`developer/http/playground-images.md`（新增 `output_size`，并修正示例里不合法的 `"2k"`），`guides/image-generation.md`（新的操作流程，只写面板上的标签）。同时更新了 `apps/docs/examples/config.example.jsonc`，以及 `agent-doc/` 的 `admin-panel.md`、`configuration.md`、`telegram-agent-flow.md`、`verification.md`。
- 截图场景 `images.shot.ts` 改为选择 16:9 和 2K，更新了过时的注释，并给 `labels-*.ts` 增加 `aspectRatio` 和 `outputSize`。`pnpm run docs:screenshots` 重拍了全部 78 张，但上一轮是在 `win32-x64` 上拍的，本机是 `darwin-arm64`，字体渲染不同，所以每张都有像素差异。这次只发布界面确实有变化的 `images/generate-workbench`、`images/generation-record`、`images/image-settings`（中英各一张），其余 72 张还原。`manifest.json` 只保留场景描述的改动，生成器元数据仍记录上一轮全量拍摄。

## 验证

```bash
pnpm test
# Test Files  500 passed (500) / Tests  2653 passed (2653)

pnpm exec vitest run test/image        # 拆分 admin-server.test.ts 之后
# Test Files  23 passed (23) / Tests  91 passed (91)

pnpm run check && pnpm run lint && git diff --check
# 全部退出码 0

pnpm run admin:test:e2e
# 47 passed

DOCS_BASE_PATH=/ pnpm run docs:build && DOCS_BASE_PATH=/ pnpm run docs:verify
DOCS_BASE_PATH=/surowan/ pnpm run docs:build && DOCS_BASE_PATH=/surowan/ pnpm run docs:verify
# Verified 148 HTML/Markdown pages in two locales, 39 screenshots (90 page references), ... 538 HTTP resources
# 构建后 git status 中没有构建产物

pnpm run docs:screenshots
# docs:screenshots published 39 scenarios (78 PNGs)；76 passed
```

- 后端测试先写后实现，包括：包内的 `size.test.ts`、`openrouter.test.ts`、`output-size.test.ts`；`test/image/models.test.ts` 用真实目录形态的 fixture；`test/image/admin-server-output-size.test.ts` 用真实 `AdminServer` 加 faux fetch，断言像素模型的上游请求体是 `size: '2736x1536'` 且不含 `aspect_ratio`，档位模型发 `resolution: '2K'` 和 `aspect_ratio: '16:9'`；不支持的档位返回 400 `unsupported_capability`，上游调用为 0，也不产生生成记录；旧模型配置能加载，按 `auto` 生成，显式指定档位时被拒；落盘快照的 `authored.outputSize` 也一并断言。
- `admin-server.test.ts` 超过 pre-commit 的 5000 token 上限（5866），已拆成 fixture 模块和两个测试文件，测试总数仍是 4。
- 人工走查：用 `E2E_SEED_LOCALE=zh-CN pnpm run admin:dev:mock` 起服务，再用 Chrome DevTools 检查。覆盖 1864px 与 390px 两种宽度、亮暗两种主题、中英两种语言。检查了标签插入、按一次退格删掉整个 token、16:9 下的像素标签，以及提交请求体里的 `outputSize: "2K"`。这次走查由实现方完成，不是独立 QA 录屏。

未运行：用真实 OpenRouter key 做像素模型和档位模型的上游验收；独立 QA 的交互录屏。

## 提交

```txt
cb1ea57c Add image output size and rework the generate workbench
de3d1939 Refresh image workbench docs screenshots
```
