# Surowan - 20261130 机器人指定分辨率与图片模型能力同步

## 背景

这是 [20261130-image-generate-workbench.md](20261130-image-generate-workbench.md) 的续篇，仍在 PR #136 里。用户看过第一轮交付后提了四点：

1. 允许改后端。
2. 机器人要能指定分辨率，默认仍是自动。
3. 文档站里生图工作台和图片设置的截图要更新。
4. 之前保存的模型，能不能做一次访问 OpenRouter 的 migration；不合适可以先不做。

改动前：

- `image_generate`（`src/plugins/image/image.ts`）只有 `aspect_ratio` 和 `resolution`（质量），聊天里的生成永远是 `outputSize: 'auto'`；而 `list_image_models` 已经返回 `sizeControl` / `outputSizes`。
- `sizeControl` / `outputSizes` 只在「图片设置」添加模型时从目录写入。之前保存的模型没有这两个字段，被当成「无分辨率」，生成页不显示分辨率字段。

关于第 4 点，咱判断服务端自动迁移不合适：它会在服务启动时不经确认就改写运维的 `config.jsonc`，还要求启动时能访问 `openrouter.ai`，离线部署会受影响，结果也取决于当时的网络。所以改成在面板里做一个显式操作：它与迁移做同样的事，但只写进草稿，由人点「保存并应用」后才落盘。这样不用新增后端写端点，也顺带覆盖了「OpenRouter 上的能力后来又变了」的情况。

子任务仍由 pi 完成（`magpie/auto/deepseek-v4.1-flash`，思考强度 max）：Agent 工具与「同步能力」两路并行，文档随后单独一路，最后用 open-code-review 审阅。

## 主要变更

### 1. `image_generate` 新增 `output_size`

工具 schema 在 `resolution` 之后加了可选的 `output_size`，取值就是核心词汇表（`auto`、`512`、`768`、`1K`、`1.5K`、`2K`、`4K`）。bridge 只在传了值时才把它交给 `generationCreateSchema`，与 `resolution` 的写法一致：

```ts
// src/image/bridge/submission.ts
      ...(params.outputSize === undefined ? {} : { outputSize: params.outputSize }),
```

插件契约 `src/plugins/plugin.ts` 的 `ImagePluginBridge.submit` 同步加了 `outputSize`。不支持的档位沿用核心已有的拒绝路径：`assertGenerationFitsCapability` 报 `unsupported_capability`，不会创建记录、任务，也不会调用上游。

工具说明新增一句（节选）：

```text
resolution is quality only; output_size is the separate output resolution tier, which you SHOULD omit (auto)
unless the user asks for a size or the request clearly needs one, and you MUST use only values the chosen model
lists in capabilities.outputSizes from list_image_models (a model without sizeControl, or with none, accepts only auto).
```

`src/plugins/image/skills/image-generation/SKILL.md` 第 4 条也按同样的意思补充了说明。

### 2. 图片设置的「同步能力」

合并逻辑是一个纯函数，按 `upstreamModel` 和 `providerTag` 匹配端点，只替换 `capabilities`，其他字段和行的顺序都不动：

```ts
// apps/admin-next/src/components/image-settings/sync.ts
    const endpoint = fetch.endpoints.find((entry) => entry.providerTag === model.providerTag);
    if (endpoint === undefined) {
      results.push({ key: model.key, status: 'missing' });
      return model;
    }
    if (endpoint.unavailableReason !== null) {
      results.push({ key: model.key, status: 'unavailable', reason: endpoint.unavailableReason });
      return model;
    }
    if (sameCapabilities(model.capabilities, endpoint.capabilities)) {
      results.push({ key: model.key, status: 'unchanged' });
      return model;
    }
    results.push({ key: model.key, status: 'updated' });
    return { ...model, capabilities: endpoint.capabilities };
```

`sync-button.tsx` 对每个不同的 `upstreamModel` 只请求一次现有的 `GET /api/image/models/endpoints`（经 query client，`staleTime: 0` 强制刷新），合并一次后写进草稿。toast 用 i18next 复数，例如「已同步 1 个模型，保存后生效」。供应商不见了、变成不可用或读取失败的行保留原能力，并在该行显示带图标的警告，写法是告诉人怎么修，例如「OpenRouter 上已找不到这个供应商，请重新添加或移除」。

同步期间页面锁住模型区和保存按钮：

```tsx
// apps/admin-next/src/pages/image-settings.tsx
              <SyncCapabilitiesButton
                models={models}
                setModels={setModels}
                onResults={(results) => setSyncNotes(new Map(results.map((result) => [result.key, result])))}
                syncing={syncing}
                onSyncingChange={setSyncing}
                disabled={save.isPending}
              />
```

`syncing` 同时控制模型 `fieldset` 的 `disabled` 和保存栏的 `submitDisabled`。`model-capabilities.tsx` 对没有 `sizeControl` 的模型显示「分辨率：未同步」，`sizeControl: 'none'` 的模型照旧不显示尺寸。

顺手修了操作列：英文 `Remove` 原来会被挤成 `Remov / e`，已发布的英文截图里也是这样。现在这一列宽 112px，并且 `whiteSpace: nowrap`。宽度按最长的德文 `Entfernen` 量出来，中、英、德、阿四种语言在 1440 和 1864 宽度下都不再折行。

### 3. 审阅

open-code-review 审阅了 16 个文件，提出 3 条意见，都已核实并修复：

- **中**：同步期间仍可以点保存。保存让 image-config 失效，表单按 revision 重新挂载，刚同步进草稿的能力就丢了。修法：把同步状态提到页面上，同步期间锁住保存和模型区（见上节）。
- **低**：toast 计数和行内警告用的是请求前的快照，写进草稿的却是当前草稿。同步期间新加的行会被判为失败，且不显示警告。草稿锁住后两者必然一致，改成只合并一次并原样应用。
- **低**：`SyncNote` 的嵌套三元改成穷举 `switch`。

### 4. 截图夹具与文档

- `apps/admin-next/e2e/server-docs-image.ts` 的假端点补了 `size: { type: 'boolean' }`，与种子模型的 `sizeControl: 'pixels'` 保持一致。否则在文档夹具上点「同步能力」，会把种子模型降级成没有分辨率。
- 文档（中英一起改）：`agent-doc/telegram-agent-flow.md`（机器人可以指定分辨率）、`admin-panel.md`、`configuration.md`、`verification.md`（新增两个测试的条目），`apps/docs` 的 `configuration/image.md` 与 `guides/image-generation.md`（旧模型改用「同步能力」，不再需要删掉重加；机器人在你要求时会选分辨率，否则保持自动）。`manual:prepare` 打包了 76 篇文档。
- 截图：`image-settings` 拍进了「同步能力」按钮和不再折行的操作列；`generate-workbench`、`generation-record` 用同一份构建重拍。全量 `pnpm run docs:screenshots` 只有 `tools/recurring-alarm` 一个场景失败。它断言下一次触发是周一，只有在周一 09:30 之前跑才成立，这次运行时已过周一 23:00。所以用 `DOCS_SHOTS_ALLOW_INCOMPLETE=1 ... -g "images/"` 聚焦重拍，8 个用例通过，再从暂存目录取这 3 个场景的中英图片。这个时间炸弹是原来就有的，本次没有改。
- 上一篇 devlog 里的提交 hash 被本次 rebase 改掉了，已顺带改正为 rebase 后的 `e2037fdf` 与 `0def96c3`。

## 验证

```bash
pnpm exec vitest run test/image/agent-output-size.test.ts apps/admin-next/src/components/image-settings/sync.test.ts
# 5 + 10 条通过（先写后实现）

pnpm test
# Test Files  503 passed (503) / Tests  2668 passed (2668)

pnpm run lint && pnpm run check && git diff --check
# 退出码 0（rebase 后再跑一次 lint：通过）

DOCS_BASE_PATH=/ pnpm run docs:build && DOCS_BASE_PATH=/ pnpm run docs:verify
DOCS_BASE_PATH=/surowan/ pnpm run docs:build && DOCS_BASE_PATH=/surowan/ pnpm run docs:verify
# 两种 base path 都通过，构建后没有多出构建产物
# test/docs/*.test.ts 逐个文件跑：通过

pnpm run admin:test:e2e
# 47 passed（由 worker 在最后一次修复后运行）
```

- `test/image/agent-output-size.test.ts` 通过 `test/image/agent-fixtures.ts` 驱动真实的工具：
  - 像素模型传 `output_size: '2K'` 和 `16:9`：快照的 `authored.outputSize` 为 `2K`，上游请求体是 `size: '2736x1536'`，不含 `aspect_ratio`
  - 档位模型：请求体带 `resolution` 和 `aspect_ratio`
  - 不传：快照为 `auto`
  - 不支持的档位：不产生记录、任务或上游调用，审计里留有拒绝状态
  - 非法字面量 `8K`：被输入校验拒绝
  - 把透传那一行删掉，5 条里有 3 条失败
- 人工走查（`E2E_SEED_LOCALE=zh-CN pnpm run admin:dev:mock`，Chrome）：用 `PUT /api/image/config` 把种子模型改成旧格式，再加一个供应商已不存在的旧模型。点「同步能力」后，前者出现「Resolution: 1K、2K、4K」，后者显示警告并保留原能力。worker 另外用延迟 1.5 秒的端点确认：读取期间保存、模型区和同步按钮都被禁用，读完后恢复。

未运行：用真实 OpenRouter key 让机器人发起带分辨率的生成；独立 QA 的交互录屏。

## 提交

```txt
3b17d4b3 Let the bot pick an image size and sync saved model capabilities
ad7e061a Refresh image docs screenshots for capability sync
```
