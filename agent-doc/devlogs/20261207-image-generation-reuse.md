# Surowan - 20261207 生图记录详情：「复用」按钮与实心「重试」

## 背景

用户在 Admin Panel 的生图记录详情页（`/image-generations/<id>`）提了两条反馈：

1. 「重试」按钮不要用 outline 样式，改用 solid。
2. 加一个「复用」按钮：点击后直接在图片工作台的编辑器里复现这次生成的提示词和素材顺序，可以再编辑、再生成。按钮用 primary 颜色、solid 样式。

改动前的状态：

- 详情页顶部只有在生成结束后才出现的「重试」（`variant="outline" color="secondary"`），它原样重发同一份快照，不能改。
- 工作台（`/image-generate`）的表单状态全是本地 `useState`，没有任何入口可以带着已有内容打开。
- 工作台以提示词文本为引用的唯一事实来源，只认内联的 `{{image:<id>}}` / `{{prompt:<id>}}`，图片交给模型的先后就是 `{{image:…}}` 首次出现的顺序。
- 服务端快照的 `imageAssets` 顺序是「内联图片按首次出现，然后是 `authored.inputImages`」（`packages/image-service/src/resolve.ts` 的 `resolveSnapshot`）。Agent 提交的生成可以带不在正文里的图片（`input_image_refs` 导入的会话媒体、`library_image_refs`），而面板编辑器没有表达这类图片的通道。

约束：项目禁止直接 `useEffect`；Koi 设计规则（按钮同组同形同高、主操作在末尾、文案用中文动词）；每个 staged 文件不超过 5,000 token 的 pre-commit 检查。

## 主要变更

### 1. 详情页按钮

`apps/admin-next/src/pages/image-generation-detail.tsx` 的顶部操作行改为常驻：「重试」仍只在生成结束后出现，改成 `variant="solid" color="secondary"`；新增「复用」，始终显示，用 `ButtonLink` 渲染成真正的链接（可以中键新开），图标用笔（`EditIcon`）。面板里的 `CopyIcon` 已经表示「复制到剪贴板」，所以不用它。

```tsx
<ButtonLink
  to="/image-generate"
  search={{ from: record.id }}
  variant="solid"
  color="primary"
  iconStart={<EditIcon />}
>
  {t('image.detail.reuse')}
</ButtonLink>
```

### 2. 工作台的 `?from=` 预填

- `apps/admin-next/src/routes/image-generate.tsx` 加 `validateSearch`：只接受 UUID 形式的 `from`（转小写），其它值忽略。没有 `from` 时页面与原来一样，也不发查询。
- `apps/admin-next/src/pages/image-generate.tsx:66` 的 `ReuseLoader` 用与详情页相同的查询键 `['image-generation', from]` 读记录，关掉聚焦与重连刷新，等数据到了再挂载表单。表单用 key 区分 `${from}:blank` 与 `${from}:seeded`，`useState` 只在挂载时取初值，所以换来源或从有到无都是全新表单，后台刷新也不会改掉用户已经编辑的内容。等待用 `isPending` 而不是 `isLoading`：离线打开时查询会暂停，`isLoading` 为 false，会误判成失败、先挂出一张空表单，恢复网络后又把它卸载。
- 读取失败时，表单上方显示错误提示和「重试」（调用 `refetch()`），下面是空表单；重试成功后 key 变成 `:seeded`，换成预填好的表单。

### 3. 提示词与参数的映射

`apps/admin-next/src/components/image-generate/reuse-seed.ts:24` 的 `seedFrom` 把快照映射成表单初值：`resolution` 对应表单的质量，`outputSize` 缺失（旧记录）按 `auto`，模型、比例、数量取快照值。提示词由 `prompt-refs.ts:72` 的 `seedPromptWithImages` 生成：保留 `authoredPrompt`，再把快照里没有内联的图片按快照顺序各占一行追加成 `{{image:<id>}}`。因为快照本来就是内联图片在前，追加后 token 的首次出现顺序就等于当时交给模型的顺序。

```ts
export function seedPromptWithImages(authoredPrompt: string, imageIds: readonly string[]): string {
  const present = new Set(referencedIds(authoredPrompt, 'image'));
  const missing: string[] = [];
  for (const id of imageIds) {
    const key = id.toLowerCase();
    if (!present.has(key)) {
      present.add(key);
      missing.push(refToken('image', id));
    }
  }
  // ...
}
```

代价是追加的图片在提示词里多了「图 N」标签，原来 Agent 提交时没有；这是编辑器唯一能表达的形式。Agent 的提示词上限 8000 字，即使追加 16 张图的 token 也碰不到 32000 字的上限。

### 4. 设置被悄悄调整时的警告

模型列表加载后，如果预填的模型已不存在（回退到第一个模型），或比例、质量、分辨率不再被支持（回退到 `auto` 或第一个选项），或数量超过上限被截断，表单上方显示一条警告，列出被调整的设置，例如「原来的设置有部分已不可用，已调整：模型、比例、数量。生成前请检查一下。」。判断逻辑是纯函数 `adjustedFields`（`reuse-seed.ts:56`）：只有当前存储值仍等于预填值时才计入，用户自己改过的字段不算。生成按钮不禁用。

### 5. 按 token 上限拆分工作台

工作台页面加上加载器和提示后是 5,539 token，被 pre-commit 拒绝。按职责拆进已有的 `apps/admin-next/src/components/image-generate/`：`output-grid.tsx`（原样移动）、`effective-settings.ts`（按模型能力收窄参数的纯逻辑）、`parameter-row.tsx`（模型、比例、分辨率、质量、数量这一行）、`reuse-notices.tsx`（错误提示与警告）。页面降到 3,902 token，行为不变。

### 6. 文案与文档

- 四个 locale（zh-CN、en、de-DE、ar）新增 `image.detail.reuse`、`image.generate.reuseFailed`、`image.generate.reuseAdjusted`；德语沿用目录里的正式语域。
- 用户手册 `apps/docs/content/{zh,en}/docs/guides/image-generation.md` 在生图记录一段补一句「复用」的用法。截图没有重拍（用户决定）。
- `agent-doc/admin-panel.md` 的工作台段落补充 `?from=` 预填流程。

## 验证

实施由 Orca worker（Claude Sonnet）完成，review 两路：pi（`magpie/group/deepseek-v4.1-flash`，effort max）与 open-code-review。两边都没有高严重度问题；采纳的意见（加载状态、失败文案、悄悄调整的警告、图标）已在本提交内修完。未采纳：快照里已归档或已清理的参考图（编辑器会标成未知素材，提交时服务端拒绝）、`extendedData` 不带入、不合法的 `from` 被静默忽略。

```bash
pnpm exec vitest run apps/admin-next/src/components/image-generate apps/admin-next/src/locales
# 34 passed（reuse-seed 10、prompt-refs 9、locales 15）
pnpm run check
# exit 0
pnpm run lint
# exit 0
pnpm run admin:build
# ok
pnpm run admin:test:e2e
# 49 passed（拆分后重跑，含 30-dev-mock）
pnpm run docs:build && pnpm run docs:verify   # DOCS_BASE_PATH=/ 与 /surowan/ 各一遍
# pass；构建后 git status 只有本次改动
git diff --check
# clean
```

界面在打桩的 mock 后端上截图检查过：详情页、预填后的工作台、调整警告、读取失败，覆盖 zh-CN 浅色与 en 深色的桌面宽度，以及 zh-CN 浅色的手机宽度。

未执行：在浏览器里点「重试」并成功重新预填的完整路径（只由 key 切换的代码保证）；de-DE 与 ar 的界面渲染；用真实生成数据（含 Agent 提交、带非内联参考图的记录）做一次复用。

## 提交

```txt
cf1967e1 Add reuse button to image generation detail
```
