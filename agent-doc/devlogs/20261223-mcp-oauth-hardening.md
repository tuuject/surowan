# Surowan - 20261223 MCP OAuth 合并前加固

## 背景

审阅 PR #206（`80cc412a`）时复现了五个问题：

- Claude Code 公开的 CIMD 回调是不带端口的 `http://localhost/callback`，运行时用随机端口，整串精确匹配会拒绝它。
- Admin E2E 的路由完整性检查失败：`oauth.authorize.tsx` 没有冒烟入口。CI 不跑这套 E2E，所以 PR 检查是绿的。
- 重放已轮换的刷新令牌或用过的授权码只会被拒，已经发出的令牌继续有效。
- `POST /oauth/register` 不需要登录，每次都往 Bot 共用的 SQLite 写一行，没有上限；过期令牌也从不删除。
- CIMD 拉取先读完整个响应才检查 16 KiB 上限；校验地址和建立连接各解析一次域名；自带的地址表漏掉 `fe90::1`、`64:ff9b::/96` 等。

本改动基于 `feature/mcp-oauth` 的 `80cc412a`。

## 主要变更

### 1. 本机回调忽略端口

`src/ingress/admin/oauth/redirect.ts:26` 先做精确匹配，不中再比较去掉端口后的本机 HTTP 地址，主机、路径和查询串仍须一致。RFC 8252 7.3 只要求 IP 字面量，这里把 `localhost` 也算进去，因为 Claude Code 用的就是它。授权码仍绑定请求时的完整回调。允许的本机主机增加 `[::1]`。

### 2. 重放会撤销授权

`src/ingress/admin/oauth/tokens.ts:102` 与 `:176`：用过的授权码或轮换过的刷新令牌再次出现时，整个授权和它的令牌一起失效。授权码要先通过 PKCE 校验，只拿到授权码的人不能借此断开应用；刷新令牌要先匹配客户端。

授权码要能找到它换出的授权，所以 `mcp_oauth_codes` 增加 `grant_id`。`077_mcp_oauth.sql` 还没有合并和发布，直接改了这份迁移，没有另开 078。换码、刷新和撤销各在一个事务里完成。

### 3. 注册与令牌有上限

`src/ingress/admin/oauth/clients.ts:148`：从未获批的动态注册只保留最新 200 条，旧的先删。没有选择到顶就拒绝，否则几百个请求就能让所有真实客户端注册不了。有授权码或授权记录的客户端不会被删，已撤销的也保留。没有加按地址限流，因为反向代理后面所有访客共用一个地址。

发新令牌时顺手删除已过期的令牌。轮换过的刷新令牌留到自然过期，重放检测要用。

### 4. CIMD 复用 web_fetch 的传输层

`src/ingress/admin/oauth/cimd.ts:46` 改用 `src/plugins/web-fetch` 的地址策略、固定地址连接和限长读取。域名只解析一次，连接的就是检查过的地址；读到上限就停；5 秒期限包含 DNS。测试替换的是解析和请求两个钩子，地址策略始终生效。

DNS 走 Clash、Surge 的 fake-IP 时，需要打开已有的 `web_fetch.allow_proxy_synthetic_addresses`，否则 CIMD 客户端会被拒。手册已写明。

### 5. 授权页进入路由冒烟

`apps/admin-next/e2e/01-routes.e2e.ts` 整个文件改为带 `admin.public_url` 运行，增加 `/oauth/authorize`，并让 `routePattern` 认识 `foo.bar.tsx`。`/api-keys` 的冒烟因此也覆盖了「已授权的应用」。

## 验证

```bash
git diff --check
# 无输出
pnpm run lint && pnpm run check
# 通过
pnpm test
# Test Files  676 passed (676)
# Tests  3741 passed | 2 skipped (3743)
pnpm run docs:build && pnpm run docs:verify
# Verified 154 HTML/Markdown pages in two locales
pnpm --filter surowan-admin-next run build
# 通过
playwright test e2e/00-auth.e2e.ts e2e/01-routes.e2e.ts e2e/02-agentation.e2e.ts e2e/03-chats-language.e2e.ts
# 51 passed
playwright test --workers=1 e2e/30-dev-mock.e2e.ts
# 4 passed
```

另外用默认传输层真实拉取了 Claude Code 的元数据文档：本机 DNS 走 fake-IP，开关关闭时被拒，打开后成功。DNS 不响应时 5 秒后报错。

未执行：真实的 Claude Code 或 ChatGPT 连接一台已配置域名的实例。

## 提交

```txt
61c9a73c Harden MCP OAuth callbacks, replay and registration
5ae75999 Cover the OAuth consent route in the admin E2E smoke
```
