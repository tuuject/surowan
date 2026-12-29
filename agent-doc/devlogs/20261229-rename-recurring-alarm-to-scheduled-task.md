# Surowan - 20261229 将「循环闹钟」改称「定时任务」

## 背景

中文面板、中文手册、产品知识和 agent skill 把管理员创建的周期任务叫作「循环闹钟」，与 Bot 自己的一次性「提醒」容易混在一起。用户要求统一改称「定时任务」。

历史 devlog 与 design 文档保持原文，不追改。

## 主要变更

- 管理面板的中文文案：导航、列表、新建/编辑对话框、提示、错误与 API key 权限说明里的「循环闹钟」全部改为「定时任务」，测试用的中文截图标签同步。
- 中文用户手册、HTTP 接口目录、MCP Server 文档、CLI README、产品知识提示词与 agent skill 同步改名；手册页标题由「定时任务与循环闹钟」调整为「一次性提醒与定时任务」，避免与新的总称重复。
- 重新拍摄中文文档截图 `apps/docs/content/public/screenshots/tools/recurring-alarm.zh-CN.light.png`。
- `apps/admin-next/docs-screenshots/ui-capture-scenes.mjs` 增加 `recurring-alarms-page` 与 `recurring-alarms-new-dialog` 两个场景，改前改后可用同一组场景对比。
- `skills-lock.json` 由 `pnpm run skills:sync` 更新了改动过的 skill hash。

## 验证

```bash
pnpm run lint
pnpm run check
# 通过

pnpm test
# 710 files：3924 passed，2 skipped，1 failed
# 失败的是 test/playground/only.test.ts 的 5 秒超时（与 check 并行占 CPU）

pnpm exec vitest run test/playground/only.test.ts
# 单独重跑通过

pnpm --filter surowan-admin-next run build
pnpm exec playwright test --config playwright.docs.config.ts --project=zh-CN -g "tools/recurring-alarm"
# 通过

UI_CAPTURE_ONLY=recurring-alarms node docs-screenshots/ui-capture.mjs before http://localhost:<baseline>
UI_CAPTURE_ONLY=api-keys-mode-all node docs-screenshots/ui-capture.mjs before http://localhost:<baseline>
UI_CAPTURE_ONLY=recurring-alarms node docs-screenshots/ui-capture.mjs after http://localhost:<feature>
UI_CAPTURE_ONLY=api-keys-mode-all node docs-screenshots/ui-capture.mjs after http://localhost:<feature>
UI_CAPTURE_ONLY=recurring-alarms node docs-screenshots/ui-capture.mjs compare
UI_CAPTURE_ONLY=api-keys-mode-all node docs-screenshots/ui-capture.mjs compare
# 桌面/手机、浅色/深色成对生成于 /tmp/surowan-ui-capture/compare/
```

改前改后对比图已逐张查看（列表页、新建弹窗、API key 权限弹窗），文案替换后无溢出或错位。

未运行：真实 Telegram / Discord 环境（这次只改文案）。

## 提交

```txt
cd394a4f chore: add recurring alarm capture scenes
a5cefa78 Rename Chinese recurring-alarm copy to scheduled tasks
```
