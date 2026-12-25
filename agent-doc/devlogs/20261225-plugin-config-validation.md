# Surowan - 20261225 插件提供自己的配置校验

## 背景

[整理现有插件](../design/20261225%20内部插件化架构.md#整理现有插件)五步中的第三步，目标是让辞典与网页搜索成为完整的插件。

网页搜索的配置规则原来在核心里，核心为了校验供应商，要把 `searchProviders` 一路传过约 15 个文件。漏传时会退回一份内置目录，不会报错。

本改动基于 `origin/develop` 的 `cc5ee590`。

## 主要变更

### 1. 配置校验

- 插件可选声明 `validateConfig`，检查 schema 表达不了的规则。
- `loadConfig` 总是执行全部内置插件的校验，入口是 `src/adapters/local-monolith/config/plugin-rules.ts`。`check-config`、`configure`、面板写入与 `serve` 的结论因此一致，`searchProviders` 参数全部删除。
- `src/platform/web-search.ts` 移入插件，成为 `src/plugins/web-search/engines.ts`。每个搜索供应商的规则写在自己的插件文件里，核心不再有供应商目录。
- 面板保存 MCP 设置前的预检查只看核心规则。搜索配置在读取和写入文件时校验。

### 2. 插件变为不可用

发布新配置时，核心比较哪些插件由可用变为不可用，中止这些插件所在宿主上正在运行的 Invocation，原因是 `<插件 id>_disabled`。这取代了专为网页搜索写的判断。网页搜索在三个宿主上都运行，中止范围与原因 `web_search_disabled` 都不变。

### 3. Skill 可见性

`PLAYGROUND_PROFILE.hiddenSkills` 不再列出闹钟与辞典。两个插件的 `hosts` 本来就不含 Playground，结果相同。

### 4. 边界测试

- 核心引用网页搜索的 3 条豁免全部删除，余下 3 条是 Replay 的闹钟 1 条与图片 2 条。
- 辞典不再享有整体豁免，只允许热更新清单里的 `dictionary` 配置段名。
- 删除两条测试：它们保证 MCP 预检查用对供应商目录，而预检查已不涉及搜索。

## 未改动

面板 URL、权限、配置键、错误文案、数据库与前端都没有变化。同一份文件同时违反核心规则和搜索规则时，现在先报核心规则。

## 验证

```bash
pnpm run lint && pnpm run check
# 通过
pnpm test
# Test Files  1 failed | 699 passed (700)
# Tests  1 failed | 3885 passed | 2 skipped (3888)
pnpm run admin:build && playwright test 00-auth 01-routes 02-agentation 03-chats-language 04-chat-options
# 66 passed
```

失败的一条是 `test/conventions/repo-wiring.test.ts` 的「published migrations are never edited」。`develop` 的 `cc5ee590` 改了 `037_host_neutral_identity.sql` 的注释，`develop` 自己的 CI 也因此失败，与本改动无关，这里没有处理。

可删除性实测：在临时拷贝里删除辞典与网页搜索两个目录和它们的注册行，`src` 不改其他代码即通过类型检查，插件列表正常加载。

未执行：真实搜索供应商的请求；真实部署上关闭搜索时的中止；占用固定端口的 `30-dev-mock` e2e。

## 提交

```txt
7ef0f85e Let plugins validate their own configuration
```
