# Changelog

塑料碗的所有显著更改都将记录在该文件中。

格式基于 [Keep a Changelog](https://keepachangelog.com/en/1.1.0/)，并且该项目遵循[语义版本控制](https://semver.org/spec/v2.0.0.html)。命令行客户端 `surowan-client` 单独发版，更改见它自己的 [Release](https://github.com/tuuject/surowan/releases?q=surowan-client)。

## [Unreleased]

## [0.1.1] - 2027-01-01

### 新增内容

- 可以按群或 Discord 频道允许所有成员用 `/pause` 让 Bot 安静下来，恢复仍由机器人管理员操作

### 修正内容

- Bot 很少发言的会话在上下文接近上限时，不再被裁到只剩最近一批消息，而是在 Token 预算内尽量保留历史
- 直连 Anthropic 官方 API 时，Claude 4.7 及之后的模型不再因为思考参数返回 400，思考级别（包括 `xhigh` 和 `max`）会真正生效；不能关闭思考的模型选 `off` 时按 `low` 运行
- 直连 Anthropic 官方 API 时，裁剪上下文或修改 Prompt 之后，会话不再因为历史里的思考内容返回 400
- 会话选项页、提示词页和带保存栏的设置页有未保存的修改时，离开、刷新或关闭页面前会先确认，不再直接丢掉修改；在提示词页换到另一份提示词时也一样
- 管理面板保存设置后的提示不再遮住底部的保存栏
- 群友问起定时任务时，Bot 能查到当前会话里启用的任务和下次触发时间，不再回答「没有这个任务」或重复安排一个提醒；被要求每天提醒时，会说明需要管理员在面板创建定时任务

## [0.1.0] - 2026-12-31

第一个公开版本，项目从这里进入 alpha 阶段：已经可以日常使用，但配置格式、数据库结构、管理面板和 Admin API 在后续版本里仍可能变化。

### 新增内容

- 聊天：支持 Telegram 私聊、群组与 Forum Topic，以及 Discord 服务器文字频道；可设置活跃时段、触发关键词和频道范围
- 人格与记忆：用 Prompt 定义说话方式，不同 Chat 可以用不同的指令和模型；会话上下文跨重启保留，短期记忆到期自动遗忘，长期知识由你审核后写入
- 图片与 Sticker：看懂图片和 Sticker，可选接入图片生成与编辑
- 工具：网页读取、定时提醒、受限的 MCP 工具；不向模型开放 Shell 或任意代码执行
- 管理面板：查看消息、模型调用、工具执行与用量，管理 Prompt、模型和记忆，用虚拟群聊试验人设
- 安装方式：Docker 镜像 `ghcr.io/tuuject/surowan`（`linux/amd64`、`linux/arm64`）与 npm 包 `@tuuject/surowan`

[Unreleased]: https://github.com/tuuject/surowan/compare/v0.1.1...develop
[0.1.1]: https://github.com/tuuject/surowan/compare/v0.1.0...v0.1.1
[0.1.0]: https://github.com/tuuject/surowan/releases/tag/v0.1.0
