# Surowan - 20261223 MCP OAuth 审阅建议收尾

## 背景

审阅 PR #206 时，除了五个合并前必须修的问题，还列了一批建议修的。前者见 `20261223-mcp-oauth-hardening.md`，本次处理其余各条，基于 `feature/mcp-oauth` 的 `4b14be54`。

## 主要变更

### 1. 撤销与刷新

- `src/ingress/admin/oauth/tokens.ts:59`：撤销接口只认仍有效的令牌。以前拿已轮换或过期的令牌来撤销，会断开正在使用的授权；现在按 RFC 7009 返回 200，不做改动。
- `src/ingress/admin/oauth/tokens.ts:190`：`admin.public_url` 换域名后，旧授权刷新返回 `invalid_grant`。以前刷新成功，但新令牌一用就是 401，应用不知道该重新授权。检查在轮换之前，域名改回来时原刷新令牌仍可用。

### 2. 同一 CIMD 客户端并发首次访问

`src/ingress/admin/oauth/clients.ts:112` 把「先查再插」改成一次 upsert。两个请求都在等元数据时，后写入的那个不再撞唯一约束返回 500。

### 3. 错误回答

`src/ingress/admin/oauth/index.ts:72`：OAuth 已开启时，方法不对返回 405 和 `Allow`，未知的 `/.well-known/oauth-*` 返回 404 `not_found`。以前两者都提示去配置 `admin.public_url`。

### 4. 授权页标明应用来源

`apps/admin-next/src/pages/oauth-consent.tsx:44`：CIMD 应用显示元数据所在的域名。动态注册的应用没有可核对的来源，任何人都能注册成「ChatGPT」，所以改为提醒管理员核对回调地址。

`src/ingress/admin/oauth/client-name.ts:9` 在保存应用名时去掉双向控制字符。这些字符能打乱名称前后文字的显示顺序；在入口处理，授权页、授权列表和撤销弹窗就不用各自处理。

### 5. 授权页与撤销弹窗的错误

`apps/admin-next/src/pages/oauth-consent.tsx:100`：只有 400 显示「请求无效」，网络和服务器错误显示原因和重试按钮。API 密钥页打开撤销授权弹窗时先清掉上一次的错误。

### 6. 截图场景与 skills 锁

`ui-capture-scenes.mjs` 改为等「允许」按钮出现，因为加载中的卡片也有同样的标题；英文权限名改成实际的 `Read + write`；增加域名、无效请求和重试三个场景。`skills-lock.json` 用 `pnpm run skills:sync` 重新生成，只变了三个改过的 skill 的哈希。

## 未改动

- 刷新会立即作废旧访问令牌，进行中的 MCP 调用可能因此失败。
- 元数据声明 `private_key_jwt` 的客户端仍按公开客户端接受，收紧可能挡住 ChatGPT。
- 很矮的手机视口里，语言与主题按钮仍会压在卡片右上角的空白处，不挡标题。登录页用同一布局，这次没有改。

## 验证

```bash
git diff --check
# 无输出
pnpm run lint && pnpm run check
# 通过
pnpm test
# Test Files  676 passed (676)
# Tests  3746 passed | 2 skipped (3748)
pnpm run docs:build && pnpm run docs:verify
# Verified 154 HTML/Markdown pages in two locales
pnpm --filter surowan-admin-next run build
# 通过
playwright test e2e/00-auth.e2e.ts e2e/01-routes.e2e.ts e2e/02-agentation.e2e.ts e2e/03-chats-language.e2e.ts
# 51 passed
playwright test --workers=1 e2e/30-dev-mock.e2e.ts
# 4 passed
```

完整测试之后只改了手册和 `skills-lock.json`，随后重跑了 `test/conventions` 与两个 OAuth 测试文件，55 passed。五条新的服务端测试在旧代码上全部失败。

前端没有增加 E2E，因为这套 E2E 约定只做冒烟、不断言文案。改用一次性脚本在 E2E 夹具上检查：断网后点重试能恢复，无效请求没有重试按钮，第一次撤销失败后再打开另一个应用的弹窗不带旧错误。截图覆盖桌面与手机、深浅色和中英文，三条录屏流程均跑通。

未执行：真实的 Claude Code 或 ChatGPT 连接一台已配置域名的实例。

## 提交

```txt
7b756785 Tighten MCP OAuth revocation, refresh and error answers
1e97c536 Show where an app comes from on the OAuth consent page
1d8209b6 Update skills-lock.json for the MCP OAuth skill changes
```
