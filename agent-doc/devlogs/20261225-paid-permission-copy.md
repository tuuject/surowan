# Surowan - 20261225 修正「读取和计费」的权限说明

## 背景

API 密钥页、手册、CLI README 和 agent skill 都写着 `read_paid` 可以生图、放行虚拟群聊，有的还写了续跑。这些路由的访问要求是 `write+paid`，`read_paid` 密钥调用会得到 `403`。

问题在 PR #215 的 review 中发现，那次只修了授权页，用户要求旧文案单独开 PR。

本改动基于 `origin/develop` 的 `52ffce0a`。

## 主要变更

权限归属以 `packages/admin-surface/src/specs/index.ts` 的 `specAccess()` 对全部接口的计算结果为准：

| 访问要求 | 操作 |
| --- | --- |
| `paid` | Invocation 重放、Provider 健康检查、辞典合并预览、MCP 描述起草、嘴替起草 |
| `write+paid` | Invocation 续跑、生图与重试、图片素材提取、循环闹钟的新建/编辑/立即执行、虚拟群聊放行与重试 |

- `apps/admin-next/src/locales/{en,zh-CN}/pages/api-keys.ts`：`read_paid` 的说明去掉生图，并指出哪些操作要选「全部」；`all` 的说明列出只有它能做的操作。
- 中英手册的 HTTP API、MCP Server、与 Agent 协作三页：权限表按上表重写。HTTP API 页的计费路由清单补上嘴替起草和循环闹钟。
- `packages/cli/README.md`、`skills/surowan-utils`、`skills/surowan-mcp`：同样修正。`skills-lock.json` 由 `pnpm run skills:sync` 更新。
- `ui-capture-scenes.mjs` 增加两个场景，分别截取选中 `read_paid` 和 `all` 时的创建弹窗。

循环闹钟的删除只要写权限，所以文案写明是新建、编辑或立即执行，没有笼统写「循环闹钟」。

## 未改动

- 权限判断、接口和四种模式本身。
- 产品知识提示词，原文正确。

## 验证

```bash
git diff --check
# 无输出
pnpm run lint
pnpm run check
# 通过
pnpm run docs:build && pnpm run docs:verify
# 通过
pnpm --filter surowan-admin-next run build
# 通过
pnpm exec vitest run --shard=<1..3>/3
# 合计 692 files，3850 passed | 2 skipped
```

三个分片与代码审查同时运行时，`test/playground/only.test.ts` 有一次超过 5000ms 超时。单独运行该文件通过，随后在提交后的代码上重跑所在的第 3 分片，230 个文件全部通过。

中英文、桌面与手机、明暗主题各截了改前改后图。新文案比原来多一行，弹窗没有溢出。

OpenCodeReview 提出 2 条，都针对截图脚本，未采纳：`/api-keys` 路径字面量是该文件的惯例；没有断言说明文字可见，已人工看图确认。

## 提交

- `151899ea` Capture the API key dialog per permission mode
- `a8f43912` Correct what the Read + paid mode is said to allow
