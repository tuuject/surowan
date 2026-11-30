# Surowan - 20261201 面板保存 Prompt 时保留 HTML 注释

## 背景

用户反馈：Admin Panel 的全局提示词编辑功能在保存后会删除用户写的 HTML 注释（`<!-- ... -->`），不符合预期。期望是注释一直保留在文件与编辑器里，只在交给 Agent 的那一步剥离。

改动前的链路：

- 配置加载器 `readPromptFile` 读取 Prompt 文件后直接 `return stripHtmlComments(raw)`，`RawConfig` 的 `agent.system_prompt` 与 Chat `instructions` 里存的就是去注释文本。
- Prompt 视图 `GET /prompts/global|group` 返回这份去注释文本，`content_hash` 也按它计算，所以编辑器打开时就已经看不到文件里的注释。
- 保存 `savePromptVersion` 经 `preparePromptOverride` 得到去注释模板，再把它写回 Prompt 文件、记入 `prompt_versions`。面板保存一次，文件里的注释就永久丢失；纯注释的手改也被视为「无变化」，不产生版本。

这是原先文档里写明的设计（`agent-doc/admin-panel.md`、`data-layer.md`、`configuration.md` 都记载「写入的是去 HTML 注释后的模板」），本次按用户要求改语义。约束：模型看到的 system prompt 必须保持不变（仍不含注释）；注释里的 `{{ ... }}` 依旧不参与模板校验；global 去注释后为空依旧拒绝。

## 主要变更

### 1. 剥离注释只发生在组装 Agent system prompt 时

`src/platform/agent-prompt.ts:42` 新增 `renderOperatorPrompt`，`composeAgentPrompt` 的 global/group 两层都经它渲染；runtime 拥有的 `prefix` 不剥离：

```ts
export function renderOperatorPrompt(template: string, values: PromptTemplateValues): string {
  return renderPromptTemplate(stripHtmlComments(template), values);
}

export function composeAgentPrompt(layers: AgentPromptLayers, values: PromptTemplateValues): string {
  const global = renderOperatorPrompt(layers.global, values);
  const group = renderOperatorPrompt(layers.group, values);
  // ...
}
```

`ContextBuilder.buildSystemPrompt` 与 replay 都走 `composeAgentPrompt`，`AgentPromptLayers` 因此携带原文；`systemPromptHash` 仍按组装后的文本计算，纯注释改动不会触发 Context 重建。`doctor` 输出 agent prompt 时也改用 `renderOperatorPrompt`（`src/doctor.ts:71`）。

`preparePromptOverride`（`src/platform/agent-prompt.ts:83-98`）仍对去注释文本做非空与模板变量校验，但返回原文 `value`，replay 覆盖与面板保存共用这一边界。

### 2. 配置保留 Prompt 文件原文

`readPromptFile` 现在 `return raw`（`src/adapters/local-monolith/config/index.ts:128`，BOM 仍去掉、NUL 仍拒绝）；加载时的「global 去注释后不能为空」和两层的模板校验改为对 `stripHtmlComments(...)` 的结果执行（同文件 `:88`、`:104`）。`RawConfig` 加了类型注释说明两个字段是原文。

`config/view` 的 `group_prompt_configured` 保持「Agent 实际有群指令」的含义，改为 `stripHtmlComments(chat.instructions).length > 0`（`src/ingress/admin/config-inspection.ts:126`）。

### 3. 面板保存、哈希与版本都按原文

`savePromptVersion`（`src/ingress/admin/prompts/index.ts`）写文件、记版本都用提交的原文；`unchanged` 判断改为逐字比较；`If-Match` 与视图 `content_hash` 自然变成原文的哈希。启动加载与配置应用时 `recordPromptVersionsFromConfig` 拿到的也是原文，所以纯注释手改会成为新的 `external` 版本，恢复旧版本能带回当时的注释。

纯注释保存会改变 config hash，如果仍按 hash 统计，运行中的 Invocation 会被误报为「仍在用旧 Prompt」。因此保存结果新增 `agentPromptChanged`：

```ts
const agentPromptChanged = stripHtmlComments(current) !== stripHtmlComments(content);
// ...
const affectedRunning = agentPromptChanged
  ? affectedRunningInvocations(orm, apply.status.activeHash, input.scope, configuredChatId).length
  : 0;
```

路由响应的 `context_rebuild` 从写死的 `true` 改为 `outcome.agentPromptChanged`（`src/ingress/admin/routes/prompts.ts:67`）。

### 4. 拆分 admin prompts 模块

改动让 `src/ingress/admin/prompts.ts` 超过 pre-commit 的 5,000 token 上限（20,759 字节），按职责拆成目录 `src/ingress/admin/prompts/`：`index.ts`（保存/恢复与文件写入）、`requests.ts`（body/query 解析）、`views.ts`（版本与 diff 视图）、`running.ts`（受影响运行统计与取消），原 `prompt-diff.ts` 移为 `prompts/diff.ts`。代码原样搬移，`routes/prompts.ts`、`test/prompts/admin.test.ts` 与一篇进行中设计文档的链接改指新路径，不留 re-export。

### 5. 文档

`agent-doc/admin-panel.md`、`data-layer.md`、`configuration.md` 改为描述新语义（原文写入、原文哈希、纯注释改动成为版本、纯注释保存 `affected_running: 0` / `context_rebuild: false`、`invocations/:id/prompts` 返回原文）；`data-layer.md` 注明升级前记录的旧版本存的是去注释文本。`verification.md` 同步相关测试描述。用户文档站里「HTML 注释不会进入模型」的说法仍成立，未改动。

## 验证

先写测试并确认它们在改动前失败（复现原故障），再实现：

```bash
pnpm exec vitest run test/prompts test/foundation/configuration-providers-inputs.test.ts test/runtime/config-snapshot.test.ts test/replay/prompt.test.ts
# 改动前：Tests 10 failed | 37 passed (47)
#   例：expected { status: 'unchanged', … } to match object { status: 'saved', … }
#   例：expected '# Persona\nStay kind.\n' to be '# Persona\n<!-- Why this rule exists: …'
# 改动后：Test Files 9 passed (9)，Tests 47 passed (47)
```

新增/调整的覆盖：

- `test/prompts/admin-global.test.ts`：经真实 `AdminServer` 保存带注释的全局 Prompt，断言文件、`source=file|active` 视图、`content_hash`、版本正文都含注释；纯注释保存为 `saved` 且 `affected_running: 0`、`context_rebuild: false`；恢复旧版本带回注释；手改的纯注释改动在下次应用时成为第 3 个 `external` 版本。
- `test/prompts/admin-cancel.test.ts`：有运行中 Invocation 时，纯注释保存报告 `affected_running: 0`，随后的真实修改报告 `affected_running: 1` 并可取消。
- `test/runtime/config-snapshot.test.ts`：经真实 `AgentRuntime` + Faux Provider，模型收到的 system prompt 不含注释（注释里的 `{{ agent.api_key }}` 也不会触发模板错误）；只改注释时两次 system prompt 逐字相同，`conversation_contexts.system_prompt_hash` 不变，`context_messages` 同时保留两轮 assistant 输出且不含注释文本。
- `test/replay/prompt.test.ts`：`runner.prompts()` 返回带注释原文，重放发给模型的是去注释文本。
- `test/prompts/template.test.ts`、`test/foundation/configuration-providers-inputs.test.ts`：组装只剥离 global/group 两层、纯注释层不产生人格分区；加载结果保留注释且纯注释改动改变 config hash。

```bash
git diff --check
# 无输出

pnpm run check
# tsc、packages/cli、admin-next、docs typecheck，退出码 0（拆分模块后重跑，CHECK_EXIT=0）

pnpm run lint   # 等价执行 biome lint . 与 biome format .
# Checked 1730 files, No fixes applied（format 同样无问题）

pnpm test
# Test Files 503 passed (503)
# Tests 2672 passed (2672)

pnpm exec vitest run test/prompts test/admin test/replay test/runtime/config-snapshot.test.ts test/foundation/configuration-providers-inputs.test.ts
# 拆分模块后重跑：Test Files 93 passed (93)，Tests 433 passed (433)
```

`pnpm run lint` 直接调用时被本机的 shell hook 改写了输出（报 `ESLint output (JSON parse failed…)`），因此改为直接运行脚本内的 `biome lint .` 与 `biome format .` 两步。

未运行：`pnpm run admin:build` / `admin:test:e2e`（没有前端代码改动，面板只是收到带注释的 `prompt`）；`docs:build` / `docs:verify`（未改 `apps/docs/`、`scripts/docs/` 或生成文档用的 Schema/示例）；真实部署上的面板手动保存验收；拆分模块后的完整 `pnpm test`（拆分是原样搬移，重跑了 check 与受影响的 93 个测试文件）。

## 提交

```txt
48c1c6f7 Preserve prompt comments when saving from the admin panel
```
