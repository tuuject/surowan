# Repository Guidelines

Surowan 是运行在 Telegram（私聊、群组、Forum Topic）、Discord 文字频道与 Playground 虚拟房间里的 Agent Bot：收集短时间窗口内的新消息，构造受限上下文，调用模型决定是否参与，只允许模型通过显式 Tool Call 产生宿主副作用。Node.js ≥24 直接执行 TypeScript，pnpm workspace。

验证：`pnpm run lint`、`pnpm run check`、受影响的测试（跨模块改动跑完整 `pnpm test`）。

使用者能察觉的改动，在同一个 PR 里写进 `CHANGELOG.md` 的 `[Unreleased]`，写法见 [CONTRIBUTING.md](CONTRIBUTING.md#更新日志)。

界面验收：先 `pnpm --filter surowan-admin-next run build`，再 `E2E_PASSKEYS=1 node apps/admin-next/e2e/server.ts`。截图 / 录屏：`node apps/admin-next/docs-screenshots/ui-capture.mjs`（场景在 `apps/admin-next/docs-screenshots/ui-capture-scenes.mjs`，产物默认在系统临时目录 `surowan-ui-capture` 的 `before/`、`after/`、`compare/`、`record/`）。
