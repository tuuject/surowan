# Surowan - 20261223 授权页改成和登录同一套框

## 背景

MCP OAuth 的同意页原先是管理壳外面的一块 `Panel`：没有品牌、没有语言和主题开关，宽度也和登录卡不一致。登录已经走 `AuthLayout` 的 400px 卡片，授权页看起来像另一套界面。

本改动基于 `feature/mcp-oauth` 的 `66803ead`。

## 主要变更

### 1. 抽出登录框

`AuthLayout` 从 `apps/admin-next/src/pages/auth.tsx` 挪到 `apps/admin-next/src/components/app-shell/AuthLayout.tsx`。登录页继续用它；`description` 改成可选，方便加载和无效请求只留标题。

### 2. 同意页复用同一张卡

`apps/admin-next/src/pages/oauth-consent.tsx` 不再用 `Panel` 和 `KvList`。标题仍是「授权应用」，说明写成「{{name}} 请求访问这个面板。」回调地址用等宽字，权限说明放进 Field 的 `help`。拒绝和允许改成与登录相同的通栏按钮，允许是表单提交。`AuthGate` 不再额外套一层居中容器。

## 验证

```bash
git diff --check
# 无输出
pnpm run lint
# biome lint / format 通过
pnpm run check
# tsc（server、CLI、admin-next）与 docs:check 全部通过
pnpm exec vitest run test/admin/mcp-oauth.test.ts
# Test Files  1 passed (1)
# Tests  5 passed (5)
pnpm --filter surowan-admin-next run build
# 通过
node apps/admin-next/docs-screenshots/ui-capture.mjs after http://localhost:58356 /tmp/surowan-mcp-oauth-polish
# oauth-consent 与 oauth-authorize-login 的 desktop/mobile × light/dark
node apps/admin-next/docs-screenshots/ui-capture.mjs compare /tmp/surowan-mcp-oauth-polish
# 登录页改前改后一致；同意页换成登录同款卡片
```

另外用同一夹具看了英文同意页（desktop/mobile × light/dark），并点过拒绝和允许：分别落到 Denied 与 Authorized。截图和对比图没有进仓库。

未执行：完整 `pnpm test`；完整 `pnpm run admin:test:e2e`。

## 提交

```txt
dbd79b62 Match the OAuth consent page to the sign-in card
```
