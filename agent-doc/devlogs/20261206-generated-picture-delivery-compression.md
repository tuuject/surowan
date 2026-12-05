# Surowan - 20261206 生成图片取消 20 MiB 输出上限，发送时本地压缩

## 背景

图片生成偶尔报「输出图片超过 20MiB 上限」。排查结论是这个上限不是平台限制：

- 它来自 `packages/image-service` 的 `MAX_IMAGE_BYTES`（抽出图片核心包时为上传定的自我保护值），生成输出顺带共用。
- 检查发生在上游已经出图、已经计费之后，图被丢掉；`executeItem` 的 catch 同时把 `usage` 与 `providerRequestId` 记成 `null`，这次付费在审计里消失。
- 它也不保护内存：OpenRouter adapter 先用 `response.text()` 读完整个响应才轮到这个检查。

真正的平台限制都在下游，而且当时都没有压缩：

- Telegram `kind:image` 走 `sendPhoto` / `sendMediaGroup`，multipart 照片上限 10 MB，另有宽高之和 ≤ 10000、宽高比 ≤ 20；原图直接上传，10 MB 到 20 MiB 之间的输出过了生成闸门却会被 Telegram 拒绝。`kind:file` 走 `sendDocument`，上限 50 MB，本地不预检。
- Discord 单文件 20 MiB、整个请求 25 MiB，超限在请求前拒绝，不压缩。
- Playground 房间的图片仓库上限 10 MiB / 40M 像素。
- 生成后的关键词提取把原图 base64 直接发给视觉模型。

用户的决定：不是真实技术限制的就取消；平台限制优先本地压缩。原图语义的 `kind:file` 不压缩，超限明确拒绝。

## 主要变更

### 1. 图片包：生成输出不再限字节

- 删除 `output_too_large`。sharp 能验证为 PNG/JPEG/WebP 且有真实尺寸的输出都会入库，成功尝试照常记录 `usage` 与 `providerRequestId`。
- `ImageStore.verifyBytes` / `store` 不再检查字节数；20 MiB 只留给上传，常量改名为 `maxUploadImageBytes`（`packages/image-service/src/contracts.ts:51`），由 `assets.ts` 的 `create()` 与 `imageCreateSchema` 执行，旧名全部迁移、不留别名。
- 没有为输出新增任何字节上限。

### 2. 宿主预算与唯一的压缩 helper

- `src/platform/im-host/policy.ts` 的 `ImDeliveryPolicy` 新增 `photoBudget` 与 `fileBudget`（`:61`、`:63`），按宿主特征表声明，core 不出现宿主字面量：
  - Telegram：照片 10_000_000 B、宽高之和 ≤ 10000、宽高比 ≤ 20，透明铺白转 JPEG（Telegram 本就把照片转成 JPEG），需要重编码时长边从 2560 起步（客户端最大显示尺寸）；文件 50_000_000 B（`:109`–`:114`）。
  - Discord：单文件 `DISCORD_MAX_UPLOAD_BYTES`，相册按 `photoByteLimit`（`:220`）平分 25 MiB 请求并扣掉信封开销，保证 `validateDiscordPart` 必然通过；透明保留为 WebP。
  - Playground：10 MiB、40M 像素、透明保留，与 `src/capabilities/media/local-assets.ts` 读同一组常量；不能发文件（`fileBudget: null`）。
- `src/capabilities/media/fit-image.ts` 是唯一的 sharp 适配 helper（`fitImage`，`:133`）：只在超预算或违反尺寸规则时重编码，按 mozjpeg 质量 85/75/65/55，再把长边降到 2048/1600/1280/1024/768/512（质量 75/55），最多 16 次编码，每次按实测字节与尺寸验收。解码像素上限 `MAX_FIT_INPUT_PIXELS = 100_000_000`（`:21`）：这些是我们自己的输出，4K 约 8.3M、8192² 约 67M 像素，仓库里 40M 的界限是给他人上传的图用的。每次编码之间检查 abort 信号与截止时间（`FitCancelledError`）。

### 3. `kind:image` 发送前适配

- `src/capabilities/send/photos.ts` 的 `planPictures`（`:325`）/ `fitPictures`（`:395`）在投递账本过滤与去重守卫之后、barrier 与 `claimSend` 之前适配图片；需要等待时，回来后从账本重新做整个决定，账本检查到认领之间仍然没有 `await`。没超预算的图原样发出（同一对象、同样字节与文件名）。
- 拒绝码：`photo_pixels_too_large`、`photo_aspect_ratio_unsupported`、`photo_too_large`、`photo_unreadable`。拒绝只写 `tool_calls` 错误行，不写 `host_sends`，不占号；只有原图在该宿主的 `fileBudget` 内时，提示文字才建议改用 `kind:file`（`fileAdvice`，`:257`），所以 Discord 的字节拒绝不会把模型引向同样会被拒的文件发送。
- `send_reply` 的预检（`src/capabilities/send/reply-check.ts`）同样先适配再交给宿主校验，校验看到的就是上线的字节；部件之间检查取消。
- 审计：有图片被压缩时，`host_sends.request_json.compressed` 记录 `{ asset_id, original, delivered }`（字节、MIME、宽高）（`src/capabilities/send/claim.ts:135`），无迁移。图库原图不动，账本按资产 ID 的语义不变，之后的 `kind:file` 仍发原图。
- 生成图片按需读取：`imageGeneration.resolve` 只返回元数据与 `read()`（`src/capabilities/send/picture-types.ts`，宿主侧由 `src/image/bridge/reconcile.ts:131` 的 `assetInfo` 与 `:145` 的 `assetBytes` 提供），只有真正要发送的图才读文件，同一次发送只读一次；已投递的重放不读任何文件。
- 适配结果的 memo 只桥接预检 → 投递与 barrier 重试：上限 `MEMO_MAX_BYTES = 256 MiB`（`photos.ts:103`），认领、终止性拒绝、取消以及 `send_reply` 结束时释放。
- 与 develop 上同期合入的 `namedByType`（按类型给文件名补扩展名）合并：压缩副本按新格式换扩展名，`kind:file` 读原图后再补扩展名。

### 4. `kind:file` 不压缩，宿主校验移到认领之前

- `src/adapters/local-monolith/telegram/host.ts:154` 新增 `validateTelegramPart`：单个文件超过 50_000_000 B 拒绝为 `telegram_upload_too_large`，提示改用 `kind:image`。
- 单条 `send` 在适配之后、认领之前调用 `host.delivery.validate`（`src/capabilities/send/deliver.ts:309`），Telegram 与 Discord 的上传超限、附件过多、请求过大都只写 `tool_calls` 错误行，不写 `host_sends`、不增 `sends_used`、不占号，与 `send_reply` 预检一致。原先按「认领后失败」形状断言的四个 Discord/Telegram 测试随之更新。

### 5. 关键词提取先缩图

- `src/image/asset-extraction.ts` 用同一个 `fitImage` 把图片缩到长边 2048、≤ 3 MiB、透明铺白的 JPEG 再发给视觉模型；适配失败抛 `AssetImageNotPreparableError`（`:88`），不调用模型、不写 `model_calls`。管理端路由返回 `422 image_not_preparable`（`src/ingress/admin/routes/image-extract.ts:178`），不再误报 `502 tool_model_unavailable`。

### 6. 文档与 Skill

- `agent-doc/` 的 `telegram-agent-flow.md`、`discord-host.md`、`data-layer.md`、`admin-panel.md`、`verification.md`；用户文档中英 `guides/image-generation.md`、`configuration/discord.md`、`developer/http/playground-images.md`；`skills/surowan-utils/references/panel.md`；`src/plugins/image/skills/image-generation/SKILL.md` 与 Discord 提示词变体。`send` 工具描述没有改：`test/discord/send-surface.test.ts` 逐字节钉住了 Telegram 与 Playground 的工具面，新规则由 Skill 与拒绝文字承载。
- Telegram 相册总大小：官方文档与 telegram-bot-api 源码说明都没有找到「一组媒体合计 ≤ 50 MB」的规则，所以不在代码里加限制；文档只陈述已验证的单张规则，真实 Telegram 验收清单新增两项相册检查（六张约 9 MB 的照片；两份各小于 50 MB、合计超过 50 MB 的原图文件）。

### 流程

Claude Sonnet worker 实现两轮提交；pi（`magpie/group/deepseek-v4.1-flash`，effort xhigh）做了一轮只读 review：无 blocker，1 个 important（相册总量，见上，未改代码）、9 个 minor。修复轮处理了其中 8 个，以及 Playground 预算；`send_reply` 预检未检查 `image_resend_requires_user`（M6）是改动前就有的问题，留作单独修复。

## 验证

```bash
pnpm exec vitest run test/send test/discord test/image test/im test/playground test/media test/prompts test/replay test/admin/admins-discord.test.ts packages/image-service
# rebase 到 9d715a0f 之后：176 files，990 passed

pnpm test
# rebase 前（worker，d477260d）：3406 passed / 8 failed / 9 skipped；
# 8 个失败全部是 test/admin/live-invocations*.test.ts 的 Windows hook 超时，干净基线上同样失败，非本次引入。
# rebase 后：616 passed / 2 failed / 1 skipped files；3409 passed / 9 failed / 9 skipped tests；
# 失败文件只有 test/admin/live-invocations.test.ts 与 live-invocations-lifecycle.test.ts（同一类 hook 超时）。

pnpm run check   # exit 0（rebase 后）
pnpm run lint    # exit 0（rebase 后）
git diff --check origin/develop..HEAD   # 无输出
pnpm --filter "./packages/*" run build   # rebase 后重建 admin-surface / image-service / cli 的 dist
DOCS_BASE_PATH=/ pnpm run docs:build && pnpm run docs:verify          # exit 0，154 页、556 个资源
DOCS_BASE_PATH=/surowan/ pnpm run docs:build && pnpm run docs:verify  # exit 0，154 页；构建后 git status 只有这篇 devlog
```

新增测试：`packages/image-service/test/output-limits.test.ts`（> 20 MiB 输出入库并记录用量、> 20 MiB 上传仍 `payload_too_large`）、`test/send/photo-fit.test.ts` 与 `test/send/photo-delivery.test.ts`（Telegram 照片/相册/尺寸规则压缩、原样直发、审计 `compressed`、认领前拒绝、取消、memo 释放、按需读取）、`test/discord/send-media-fit.test.ts`、`test/playground/image-photo-budget.test.ts`、`test/media/fit-image.test.ts`、`test/image/asset-extract-downscale.test.ts`。大图用 sharp 生成的噪声 PNG（压缩级别 0），毫秒级构建。

未执行：真实 Telegram / Discord 验收（10 MB 照片与 25 MiB 请求的实际余量、相册总量、压缩后的观感），真实 OpenRouter 大尺寸输出。

## 提交

```txt
423f29c0 Compress oversized generated pictures at delivery
8669e288 Tighten generated picture delivery after review
```
