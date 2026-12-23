# Surowan - 20261223 图片生成页：一次多张与逐张显示

## 背景

用户在 Admin Panel 的 `/image-generate` 页上用 Agentation 标了 2 条意见（视口 1456×804）：

1. 「数量」：不能一次性生成超过一张图片。
2. 「本次输出」：看起来不会实时更新，预期是先显示正在生成的提示，然后产物一张一张出来。

改动前的状态：

- 模型能力 `maxOutputs` 取自 OpenRouter 端点的 `n.max`，也就是**单次请求**能返回几张。Gemini、Flux 等模型是 1，于是数量框的上限是 1，服务端也拒绝更大的值。但 worker 一直是每张图单独发一次 `n: 1` 的请求（快照里的 `imagesPerCall: 1`），所以 `n.max` 与一次生成能要几张无关。
- 页面只保存提交接口返回的那条记录。它是「排队中、没有输出」的状态，之后没有任何请求去更新它，`OutputGrid` 在输出为空时返回 `null`，卡片因此一直空白。

## 主要变更

### 1. 输出上限不再取自单次请求的 `n`

`packages/image-service/src/contracts.ts` 新增 `MAX_OUTPUT_COUNT = 10`，两处原来写死的 10 改用它。`src/platform/image-models.ts` 从目录添加或同步模型时填这个值：

```ts
    // The endpoint's `n` bounds one call, and every image is its own `n: 1` call,
    // so an endpoint that returns one image per call still takes a full batch.
    maxOutputs: MAX_OUTPUT_COUNT,
```

`maxOutputs` 在文档里是「每次生成的输出张数上限」，管理员可能手动改小来控制花费，所以保留服务端校验。代价是**已保存的模型仍是旧值**，要在「图片设置」点「同步能力」并保存。上限为 1 时，参数行下面会给出这个提示和链接。链接在新标签页打开，否则离开页面会丢掉写好的提示词；`image-status` 查询设了 `refetchOnWindowFocus: 'always'`，切回来就能选更多张。

### 2. 数量改为下拉

上限变成 10 之后，原来的数字框会出问题：框里已有 1，再输入 5 得到 15，被截成 10，而每张都计费。改成 1 到上限的下拉，与同一行的其他参数一致。

### 3. 逐张显示

- `apps/admin-next/src/components/image-generate/output-slots.ts`：把一条生成记录换算成固定数量的格子，状态是 `waiting`、`running`、`done`、`failed`，只看最新一轮的 attempt。
- `apps/admin-next/src/components/image-generate/run-outputs.tsx`：提交后每 2 秒读一次 `GET /api/image/generations/:id`，任务结束后停止。读取失败时只替换进度那一行文字，格子不移动。
- `apps/admin-next/src/components/image-generate/output-grid.tsx`：每张图从排队到完成都占同一个位置，失败的格子写出原因。

后端没有改动：生图并发本来就是 1，每张完成后 attempt 与素材立即落库，读取接口已经能返回中间状态。`test/image/admin-server-progress.test.ts` 固定了这个行为。

### 4. 部分失败的审计详情

`apps/admin-next/src/pages/image-generation-detail.tsx` 原来在有错误时只显示错误框，成功的图片不出现。多张生成让部分失败更常见，所以改为错误与图片都显示。

### 5. 一次手势只提交一次

QA 发现双击「生成」会提交两次。按钮只在请求进行中禁用，本地服务器的响应比双击还快，第二下点到的是已经恢复的按钮；每次提交都带新的随机幂等键，服务端无法识别为重复。用真实鼠标和键盘输入复现时，间隔 0–400ms 的双击都会发出 2 个请求，按住回车 2 秒发出 45 个。

`apps/admin-next/src/lib/submit-gate.ts` 把连续触发算作一次，停顿满 1 秒才接受下一次。被挡下的触发也会刷新计时，所以按住回车多久都只算一次：

```ts
    enter: (at) => {
      const repeated = submitting || at - last < REPEAT_WINDOW_MS;
      last = at;
      if (repeated) {
        return false;
      }
      submitting = true;
      return true;
    },
```

时间取 `event.timeStamp`，即输入发生的时刻，不受渲染卡顿影响。提交失败后立即放行，不妨碍重试。没有改成复用幂等键：用同样的内容再生成一批是正常用法，服务端不能据此去重。审计详情的「重试」不需要改，任务排队或执行时服务端会拒绝。

### 6. 文档与截图

更新中英文 `configuration/image.md` 与 `guides/image-generation.md`。文档夹具的模型上限改为 10，重拍 `images/generate-workbench` 与 `images/image-settings`（中英各一张），其余截图没有重拍。

`ui-capture` 增加图片生成的场景与录屏流程，并支持用 `UI_CAPTURE_ONLY=<前缀>` 只跑一部分。

## 验证

```bash
npx vitest run --shard=1/2 --maxWorkers=3 & npx vitest run --shard=2/2 --maxWorkers=3
# Test Files  339 passed (339) / 340 passed (340)
# Tests  1881 passed (1881) / 1884 passed | 2 skipped (1886)
pnpm run lint && pnpm run check
# 通过
pnpm --filter surowan-admin-next exec playwright test
# 55 passed
pnpm run docs:build && DOCS_BASE_PATH=/ pnpm run docs:verify
# Verified 154 HTML/Markdown pages in two locales, 39 screenshots (90 page references)
```

- 全量测试跑在 QA 修复之前。修复只涉及面板前端、文档与截图脚本，之后重跑了 `apps/admin-next/src`、`test/image`、`test/docs`、`packages/image-service`。其中 3 项 `test/docs` 用例与 e2e、文档构建同时跑时触发 5 秒超时，单独重跑 `test/docs` 为 149 passed。
- 独立 QA 由另一个 agent 完成：在真实图片服务（上游在进程内模拟）上从上限 1 走完「同步能力 → 保存 → 选 4 张 → 生成」，并覆盖逐张完成、中途失败、全部失败、进度读取失败后恢复、10 张、390px、暗色与英文界面。上限提示链接丢失提示词、进度提示推动格子、审计详情隐藏成功图片这三个问题由 QA 发现，已修复并重录。

- 双击修复后，在真实图片服务上用真实鼠标和键盘输入重跑同一组检查：双击（间隔 0、40、90、130、200、400ms）、三连击、按住回车 2 秒都只发 1 个请求；间隔 1.5 秒的两次点击、失败 300ms 后再点都发 2 个。随后重跑 lint、check、e2e（55 passed）、文档构建与校验，以及全量测试：3770 passed、2 skipped、1 failed。失败的是 `test/playground/only.test.ts` 的 5 秒超时，与改动无关，单独重跑 3 次均通过。

未执行：真实 OpenRouter 上游的付费生成。

QA 指出但没有处理的已有问题：

- 生成途中离开页面再回来，表单与「本次输出」清空，任务只能在「生图记录」里找到。
- 第一批没跑完就再次提交，卡片换成第二批；第二批排在第一批后面，页面没有说明它在等什么。
- 390px 宽时，「图片设置」的凭据字段右侧被截掉 29–41px。

## 提交

```txt
944cfef9 Add image generation scenes and flows to the UI capture script
7ce0f978 Generate up to 10 images per run and show them as they finish
bb22fca7 Count a double click or a held Enter on Generate as one run
```
