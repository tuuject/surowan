# Surowan - 20261129 Admin Panel 集成 Agentation 界面审查工具栏

## 背景

用户想在官方实例上直接做 Admin Panel 的 UI/UX 审查，把标注交给 Coding Agent。要求：用 [Agentation](https://agentation.com)，由服务端配置文件里的开发者开关控制，默认关闭，production build 里也能用。

调研 `agentation@3.1.2`（2026-09-22 发布，`npm pack` 解包后读源码与许可证，不安装、不执行脚本）得到的约束：

- **许可证**：npm 声明 `PolyForm-Shield-1.0.0`，不是 OSI 开源。包内 `LICENSE` 标题写 PolyForm Shield 1.0.0，正文却是 MIT 风格的自定义条款：允许使用、修改、分发；不得用它提供与 Agentation 或许可方含它的产品竞争的产品或服务；不得删除声明；分发时必须附带许可证。Surowan 是 Apache-2.0 项目，Docker 镜像会分发 `apps/admin-next/dist`，所以构建产物必须带上许可证全文。
- **样式**：没有独立 CSS，运行时往自己的 shadow root 注入 `<style>`，不支持 nonce。面板 CSP 已有 `style-src 'self' 'unsafe-inline'`，可以直接用。
- **网络**：只会访问宿主传入的 `endpoint`（`agentation-mcp` 同步，`fetch` 加 `EventSource`）与 `webhookUrl`，没有遥测。工具栏设置里允许手填 webhook。
- **production 降级**：库在 `process.env.NODE_ENV === "development"` 时才读 React 组件名与源码位置，正式构建里只有 DOM 路径、文字与计算样式。
- **全局副作用**：挂载时把 `setTimeout` / `setInterval` / `requestAnimationFrame` 换成可冻结的包装（「Pause animations」用），卸载时 `unfreeze()`。
- **浏览器存储**：标注存在 `localStorage` 的 `feedback-annotations-<路径>`，保留 7 天。

## 主要变更

### 1. 配置开关与 session 下发

`developer` 段新增 `agentation`（boolean，Schema 声明默认 `false`），`assembleRawConfig` 归一为 `false`，并加入热更新白名单：

```ts
// src/platform/config/diff-merge.ts
  'developer.record_agent_thinking',
  // Read by every session lookup of the panel; the page loads or drops the toolbar.
  'developer.agentation',
```

前端从 `GET /api/auth/session` 得知是否加载工具栏。认证处理器多拿一个 `configStore`，每次请求现读运行值，只对已认证会话返回 `true`：

```ts
// src/ingress/admin/routes/auth.ts
          // Only a signed-in administrator is told to load the annotation
          // toolbar; the sign-in page never learns the developer switch.
          agentation: session !== null && configStore.current().config.developer.agentation,
```

放进 session 而不是 `GET /developer`，是因为根布局本来就要查 session；而 `/developer` 读配置文件，`ConfigReloader` 未接线时还会返回 503。

`GET /api/developer` 增加 `agentation` / `active_agentation`，`PUT /api/developer` 接受 `agentation?: boolean`，与另外两个开关一样只写请求里带的字段。

### 2. 懒加载分块与出网边界

`apps/admin-next/src/components/agentation-toolbar.tsx` 是唯一静态引入 `agentation` 的模块，只传 `appName`，不传 `endpoint` 与 `webhookUrl`：

```tsx
export default function AgentationToolbar(): ReactElement {
  return <Agentation appName="Surowan Admin Panel" />;
}
```

`__root.tsx` 用 `React.lazy` 引入它，只在已认证外壳且 `session.agentation` 为真时渲染。分块加载失败时只打 `console.warn`、渲染空，不让路由错误边界接管整页：

```tsx
const AgentationToolbar = lazy<ComponentType>(() =>
  import('@/components/agentation-toolbar').catch((error: unknown) => {
    console.warn('The Agentation toolbar failed to load', error);
    return { default: () => null };
  }),
);
```

构建结果：`assets/agentation-toolbar-*.js` 438.35 kB（gzip 100.13 kB），入口 `index-*.js` 里只有一个动态 `import()`，`feedback-toolbar` 出现 0 次，分块里 `process.env` 已全部替换。

CSP 没有改。`connect-src 'self'` 会拒绝工具栏设置里手填的 webhook，标注只能经剪贴板离开浏览器。以后要接 `agentation-mcp`，就得放宽 `connect-src`，属于安全边界变更。

### 3. 随构建分发许可证

`apps/admin-next/vite.config.ts` 新增只在 build 时生效的 `bundledLicenses` 插件，把 `node_modules/agentation/LICENSE` 输出为 `dist/licenses/agentation.txt`。文件缺失时 `readFileSync` 直接让构建失败，避免产出不带许可证的包。依赖精确锁定为 `3.1.2`，lockfile 里的 integrity 与 `npm view agentation@3.1.2 dist.integrity` 一致。

### 4. Developer 页「UI review」面板

`apps/admin-next/src/pages/developer.tsx` 新增 `AgentationReview` 组件，放在「Model details source」与「Payload history」之间，用自己的 mutation。保存无论成败都失效 session query，工具栏随运行值在当前页挂上或卸下。四种语言补了 4 个文案键（`models.developer.agentation*`）。

### 5. 文档

- `agent-doc/admin-panel.md` 新增「Agentation 工具栏」一节，写加载路径、出网边界、浏览器侧状态、全局副作用、正式构建的局限与许可证；静态资源一节注明 `style-src 'unsafe-inline'` 是它的硬依赖。
- `agent-doc/configuration.md`、`agent-doc/verification.md`、`AGENTS.md` 的冒烟描述同步。
- 用户指南 `apps/docs/content/{zh,en}/docs/configuration/developer.md` 的标题改为「开发者选项 / Developer settings」，新增「界面审查工具栏」一节，HTTP 参考同步。

## 验证

先写测试再实现：`test/admin/developer.test.ts` 新增一条用例，覆盖缺省关闭、面板写入热应用且只写本字段（`apply.applied` 为 `['developer.agentation']`、`restart_required` 为空）、匿名 session 恒为 `false`、手改文件经 `reloadFromFile` 生效、非布尔值 400、配置文件里写字符串被拒。实现前该用例与 `auth.test.ts` 的 session 形状断言都失败，实现后通过。

```bash
pnpm vitest run test/admin/developer.test.ts test/admin/auth.test.ts
# Test Files  2 passed (2); Tests  18 passed (18)
```

新增浏览器冒烟 `apps/admin-next/e2e/02-agentation.e2e.ts`：开关关闭时不请求分块，打开后在生产 CSP 下只请求一次分块、`[data-feedback-toolbar]` 可见，且没有 console error、未捕获错误、写请求与跨源请求。反证：把 `src/ingress/admin/static.ts` 的 CSP 临时改为 `style-src 'self'`，第二条用例失败，随后 `git checkout` 恢复。

```bash
pnpm run admin:build && pnpm run admin:test:e2e
# 47 passed (50.7s)
pnpm run check
# 通过
pnpm run lint
# Checked 1712 files ... No fixes applied.
pnpm run docs:build && pnpm run docs:verify
# Verified 148 HTML/Markdown pages ... (base /)
DOCS_BASE_PATH=/surowan/ pnpm run docs:build && DOCS_BASE_PATH=/surowan/ pnpm run docs:verify
# Verified 148 HTML/Markdown pages ... (base /surowan/)；git status 只有本次改动
pnpm test
# Test Files  2 failed | 493 passed | 1 skipped (496)
```

全量 `pnpm test` 的两个失败文件是 `test/admin/live-invocations.test.ts` 与 `test/admin/live-invocations-lifecycle.test.ts`，失败原因都是 `afterThisTest` 清理钩子 `Hook timed out in 10000ms`。在主 checkout 的同一基线 `9cd9a729`（未含本改动）上单独跑这两个文件，同样是 8 条超时失败，属于本机 Windows 环境的既有问题，与本改动无关。

人工验收：用 `apps/admin-next/e2e/server.ts` 起真实后端、Chrome DevTools 操作生产构建。在 Developer 页打开开关，工具栏不刷新就出现；标注一个元素后「Copy feedback」得到含 `/developer` 路径、`App: Surowan Admin Panel`、元素与意见的 Markdown；控制台无 CSP 报错；退出标注模式后关闭开关，工具栏卸载，session 变为 `false`，`__agentation_freeze.frozen` 为 `false`。期间 toast 报告的 `admin.port` 待重启来自 E2E 夹具的随机端口，与本改动无关。

未执行：官方实例与 Docker 镜像中的真实验收、Safari / Firefox 下的工具栏表现。

## 提交

```txt
43d3e3f0 Add Agentation toolbar behind a developer switch
```
