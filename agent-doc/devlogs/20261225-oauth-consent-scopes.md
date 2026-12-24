# Surowan - 20261225 授权页与 404 对齐 Admin template

## 背景

tuuject/design #13 给 Admin template 加了 OAuth 确认页、确认成功页和 404。塑料碗的授权页还是登录卡片加四选一的权限单选，未知地址则显示路由器自带的「Not Found」。

用户要求两边样式对齐，并把权限拆成：读取必选，写入和付费各一个复选框，默认全选。

本改动基于 `origin/develop` 的 `4a46a40b`。

## 主要变更

### 1. 授权页

`apps/admin-next/src/pages/oauth-consent.tsx` 换成 template 的 460px 单卡片：应用身份、请求说明、来源地址、基本权限、额外权限、操作按钮。保留了 template 没有的「拒绝」按钮和「应用名称由对方自行填写」提醒。

服务端契约不变。`apps/admin-next/src/lib/oauth-consent.ts:8` 把两个复选框折回原有的四种 `mode`：都不勾是 `read`，只勾写入是 `read_write`，只勾计费是 `read_paid`，都勾是 `all`。

默认值因此从只读变成全部权限，这是用户明确要求的。权限说明也按实际范围重写：

- 读取包含聊天消息，而且不能关闭。
- 写入包含中止运行和重启服务。
- 生图与虚拟群聊放行的接口要求 `write+paid`，只勾计费不够。

应用名是外部输入。标题里的名字作为 React 子节点放进 `<bdi>`，不插进 `Trans` 要解析的字符串，否则名字里的标签会被当成标记。

### 2. 页面框架

`AuthLayout` 拆成 `AuthFrame`（安全区、拖拽条、语言与主题开关）和登录卡片。授权卡片会超过一屏，所以它的开关跟着页面滚动，不再固定在右上角盖住内容。登录页保持原样。

`:root` 设了 `container-type`，`body` 的背景不会铺到画布，深色模式下超过一屏的页面底部会出现色差。`apps/admin-next/src/styles/globals.css:17` 给 `html` 补上同一个背景色。

### 3. 状态页

加载失败和请求无效改成 template 的单列状态页，只有前者有重试按钮。`apps/admin-next/src/components/status/NotFound.tsx` 是新的 404，显示在管理壳内。

没有做授权成功页：同意后浏览器立即跳回应用的地址，没有显示它的时机。

### 4. 截图脚本

`ui-capture.mjs` 增加 `UI_CAPTURE_LANGUAGE`、`afterOnly` 场景，以及按流程指定视口和主题。新增 8 条录屏流程，除画面外还断言提交的 `mode`、授权记录和请求次数。

## 未改动

- API 密钥页的四选一，以及它的权限说明。`modeHints.read_paid` 和手册的权限表写着「读取和计费」可以生图，与代码不符，需要另行修正。

## 验证

```bash
git diff --check
# 无输出
pnpm run lint && pnpm run check
# 通过
pnpm test
# Test Files  688 passed (688)
# Tests  3809 passed | 2 skipped (3811)
pnpm run docs:build && pnpm run docs:verify
# Verified 154 HTML/Markdown pages in two locales
pnpm --filter surowan-admin-next run build
# 通过
playwright test e2e/00-auth.e2e.ts e2e/01-routes.e2e.ts
# 48 passed
```

中英文、桌面与手机、深浅色的改前改后截图各拍一组，登录页 8 张与改前逐字节一致。没有参与实现的 QA 会话录了 11 条流程，并手测了双击、320px 窄屏、超长回调地址和带标签的阿拉伯文应用名，没有发现产品问题。截图和录屏没有进仓库。

文档构建之后只改了面板文案和截图脚本，没有再动手册。

未执行：完整的 `pnpm run admin:test:e2e`；真实的 ChatGPT 或 Claude Code 连接；底部安全区大于 0 的真机。

## 提交

```txt
b573b92e chore: add consent, 404 and language captures to ui-capture
b1bcdf18 Align the OAuth consent page and 404 with the admin template
```
