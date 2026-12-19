# Surowan - 20261219 工具图片可作为生图参考图与 Memo blob

## 背景

线上有群友让 Bot「把我头像画一个圣诞帽版本」。Bot 先调 `read_member_profile`，头像经 `ingestToolImage` 存成 Chat 自有的本地资产（工具图片），模型确实看到了。可接下来的 `image_generate` 只能用文字重新描述一遍头像，因为头像没有任何能传给生图的引用。生成结果丢了原图的条纹背景和构图。群友追问后，Bot 只能承认「是照着头像自己描述一遍再重画的」（Invocation 14320、14324、14328）。

缺口在于工具图片通道只负责「给模型看」：

- `image_generate.input_image_refs` 只经 `scope.resolveMedia` 解析会话媒体的 `img_` 引用，`library_image_refs` 只接受管理员 promote 的素材库资产；
- bridge 的 `inputAssetId` 只会把会话媒体行转成生图核心资产；
- `save_memo_image`（产出 `pwblob://`）只认 `img_`，头像也存不成 blob。

MCP 图片结果和 web_fetch 图片走的是同一个工具图片通道，缺口相同，所以这次按「工具图片」整体补，不单给头像开口子。

## 主要变更

### 1. `toolimg_` 引用命名空间

工具图片的资产 id 是 32 位 hex，和素材库的一些 id 形状一样，所以加了显式前缀，两个命名空间不会混：

```ts
// src/platform/tool-images.ts
export const TOOL_IMAGE_REF_PREFIX = 'toolimg_';
const TOOL_IMAGE_REF_PATTERN = /^toolimg_([a-f0-9]{32})$/;
```

请求时的投影会把 `[image <assetId>]` 标记替换成图片块，所以模型其实看不到标记里的 id。现在投影标签里带上引用（`src/capabilities/media/tool-images.ts:16`）：

```txt
Tool result image 1 from read_member_profile (tool_call_id: …; image_ref: toolimg_<assetId>)
```

以下几种情况标签里有 `image_ref`：图片成功投影、模型不支持视觉、超出图片预算。`image_not_authorized` 和 `image_missing` 的提示里不带，免得把一个消费工具一定会拒绝的引用交给模型。持久化的标记仍然是 `[image <assetId>]`，不需要迁移，也没有二进制落库。

`read_member_profile`、`image_generate`、`save_memo_image`、`web_fetch` 的工具描述，以及 memory、image-generation、web-fetch 三个 skill，都写明了 `toolimg_` 可以这样用。

### 2. 授权：保留历史里的 `details.toolImages` + Chat 归属

`createToolImageResolver`（`src/capabilities/media/tool-images.ts:76`）只认 runtime 在工具边界铸造的引用：当前 Conversation 的 canonical history 里，`role = 'toolResult'`、`seq >= head_seq`、未被淘汰的行的 `details.toolImages`。引用从不从工具文本里解析。资产还必须属于当前 Chat，mime、字节数和宽高都要和铸造时的记录一致。

`retainedToolImageIndex` 把每一行保留结果都按 assetId 建索引。原来投影用的 `authorizedToolImages` 对同一个 `toolCallId` 只留第一行，新的索引不复用它。一个 resolver 只懒扫描一次历史，`image_generate` 带 16 个引用也只扫一遍。

可见性和授权一致：工具结果还留在 canonical history 里，引用就跨 Invocation、跨 resume 都能用；Context 重建、`/cut_topic` 或 GC 淘汰之后就拒绝。拒绝的审计错误码是独立的 `image_tool_ref_unauthorized`。`img_` 仍是 `image_input_ref_unauthorized`（memo 里是 `image_ref_not_authorized`），素材库仍是 `image_asset_unauthorized`。

### 3. 生图 bridge

`image_generate` 现在把 `img_` 和 `toolimg_` 按声明顺序放进同一个有序列表 `GenerationInputImage`（`src/platform/image-input.ts`），一起计入 `MAX_INPUT_REFS`。工具图片在 bridge 里的处理和 `inputAssetId` 平行：先完整授权、读出本地资产，再转成核心资产 `输入图 tool-<assetId>`。

转换缓存只复用已经转换好的核心资产，不代表授权。转换要 await，这期间引用可能被淘汰，所以在 `core.generations.create` 之前、紧挨着素材库的第二次复查，对所有工具图片（包括缓存命中的）再同步授权一次，然后检查 abort：

```ts
// src/image/bridge/submission.ts
if (toolImageAssetIds.length > 0) {
  chatId ??= conversationChatId(params.conversationId);
  if (!authorizeToolImages({ conversationId: params.conversationId, chatId, assetIds: toolImageAssetIds })) {
    throw new AgentToolImageUnavailableError();
  }
}
signal.throwIfAborted();
```

授权失败或 abort 时，不产生 generation、long task 和 provider 调用。abort 检查对 `img_` 媒体路径同样生效，这是有意的。

`image.ts` 已经接近单文件上限，把 `image_generate` 挪到了 `src/plugins/image/generate.ts`，由 `image.ts` 重导出，旧的 import 路径不变。

### 4. Memo blob

`save_memo_image.image_ref` 接受 `toolimg_`，经同一个 resolver 授权后写成 Chat 自有的 `pwblob://`。之后 `read_image` 也能读到这份拷贝。

### 5. Completions 投影

Completions API 的工具结果里放不了图片，`projectCompletionsToolImages` 会把图片挪到合成的 `user` 消息里。现在只有当图片前面那段文字精确匹配 `toolImageLabel` 的格式（`isToolImageLabel`，`src/capabilities/media/tool-images.ts:275`）时，才把它当标签复用。否则回退到生成的调用标签，不会把工具正文以 tool 和 user 两种角色各给模型一遍。

### 6. 评审

实现由 pi 子会话完成，用 open-code-review 跑了两轮：

- 第一轮 14 条。修了：转换缓存命中时跳过重新授权（4 条 high 指向的是同一个问题），改成在创建前加最终闸门；授权索引按 assetId 收录所有保留行，并且只扫一次；Completions 投影不再把正文当标签；不可用的图片不再显示 `image_ref`。
- 第二轮 12 条。修了：`prepareToolImage` 读文件前也核对保留历史，避免转换期间引用被淘汰时，图片先被写进素材库；创建前检查 abort；删掉没有调用方的 `authorizeRef`；去掉多余的 `Buffer.from` 拷贝（`vision-analysis.ts`、`image-input.ts` 里的同类写法一起改了）。

未修：

- 进程重启后重放会重新转换输入、得到新的核心资产 UUID，于是报 `idempotency_conflict`。`img_` 媒体路径本来就是这样。
- 冷转换在最终闸门之前就写入了素材库，和 `img_` 路径相同；`prepareToolImage` 加了授权以后，这个窗口很小。
- 模型不支持视觉、或超出预算时，显示 `image_ref` 前不检查资产文件还在不在。
- 投影的 `authorizedToolImages` 对同一个 `toolCallId` 仍只取首行（原有行为）。
- 磁盘文件大小和记录不一致时，审计为 `image_generate_error`。
- Playground fixture 没有走真实的 `toolimg_` 成功链路。

## 验证

```bash
pnpm run lint
# biome lint 2056 files / format 2053 files，No fixes applied.
pnpm run check
# root tsc、cli、admin-next、docs check 全部通过
pnpm exec vitest run test/image test/mcp test/memo test/media \
  test/agent/runtime-member-profile.test.ts test/agent/runtime-web-fetch-image.test.ts \
  test/playground/image.test.ts test/playground/image-submission.test.ts \
  test/playground/image-ledger.test.ts test/replay test/group-memory/recall-images.test.ts
# Test Files 84 passed (84)；Tests 403 passed | 2 skipped (405)
pnpm test
# 645 files passed；3570 passed | 2 skipped (3572)，退出码 0（pi 子会话在提交前的最终代码上运行）
git diff --check HEAD~1
# 无输出
```

新增测试：

- `test/image/agent-tool-images.test.ts`：工具图片成功成为核心资产；伪造、只暂存未铸造、同 Chat 的其他 Conversation、其他 Chat、只有文本标记没有 `details`、大写 hex 都会被拒；`img_`、`toolimg_` 和素材库引用混用时的顺序；`MAX_INPUT_REFS` 计数；跨 Invocation 可用、清空 Context 后被拒；缓存命中后清空 Context 被最终闸门拒绝；转换期间被淘汰；同一 `toolCallId` 多行时后一行仍可用；转换期间 abort。
- `test/memo/tool-image.test.ts`：工具图片存成 `pwblob://`，伪造的 `toolimg_` 被拒。
- `test/mcp/images.test.ts` 补了标签带 ref、不可用提示不带 ref、超预算保留 ref，以及 Completions 投影对正文和内联图片的处理。

未执行：真实 Telegram 群里「读头像 → 当参考图生图」的端到端验收（要真实 Bot、群友账号和付费生图），以及真实 Provider 下模型会不会主动使用 `toolimg_` 的效果评估。

## 提交

```txt
91c3a982 Let tool images serve as generation references and memo blobs
```
