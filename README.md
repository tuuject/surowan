<div align="center">
  <img src="assets/readme/logo.webp" width="128" height="128" alt="塑料碗 Logo" />

  <h1>塑料碗 Harness (Surowan Harness)</h1>

  <p>让你的赛博 OC 出门玩！</p>
  <p>可以自行部署、使用自己的 API Key 的 Telegram / Discord Agent Bot。<br />为 Telegram 私聊、群组与 Forum Topic，以及 Discord 服务器频道配置人格、记忆和参与边界。</p>

  <p>
    <a href="https://nodejs.org/"><img src="https://img.shields.io/badge/Node.js-%E2%89%A5%2024-417e38?logo=nodedotjs&logoColor=white" alt="Node.js ≥ 24" /></a>
    <a href="https://www.typescriptlang.org/"><img src="https://img.shields.io/badge/TypeScript-ESM-3178c6?logo=typescript&logoColor=white" alt="TypeScript ESM" /></a>
    <a href="https://core.telegram.org/bots"><img src="https://img.shields.io/badge/Telegram-Agent%20Bot-26a5e4?logo=telegram&logoColor=white" alt="Telegram Agent Bot" /></a>
    <a href="https://github.com/tuuject/surowan/pkgs/container/surowan"><img src="https://img.shields.io/badge/Docker-GHCR-2496ed?logo=docker&logoColor=white" alt="Docker image on GHCR" /></a>
  </p>

  <p>
    <a href="#使用前须知">使用前须知</a> |
    <a href="#快速开始">快速开始</a> |
    <a href="apps/docs/content/zh/docs/index.md">使用文档</a> |
    <a href="https://github.com/tuuject/surowan/issues">反馈问题</a>
  </p>

  <img src="assets/readme/cover.webp" width="900" alt="塑料碗主题插画：紫色调的角色、工作台与聊天屏幕" />
  <small>塑料碗和 LLM 的关系：塑料碗是皮套，LLM（比如被称为「蓝色大肥鱼」的 DeepSeek）是中之人。</small>
</div>

---

## 塑料碗是什么？

塑料碗是一个运行在 Telegram 日常对话里的 Agent Bot，可以根据对话内容自主决定是否参与互动。本项目则是一个**人设无关**的 Harness，可以为任何想要运营群宠 Telegram/Discord Bot 的群友提供开箱即用的 Harness 服务端。

它不是「一问一答」的机器人：Bot 会把短时间内的几条消息攒成一批，连同之前的聊天上下文交给模型，由模型判断要不要接话、怎么接。人格和说话方式写在 Prompt 里。

塑料碗采用 BYOK（Bring Your Own Key）方式：你需要自行部署 Bot、选择模型并承担 API 费用。项目不提供 SaaS 服务或模型额度。

### 塑料碗不是……

- 塑料碗不是 OpenClaw、Hermes、Memoh 等单 Session 个人助理产品。
- 塑料碗不是 Muse、Grok Bot、Dots 等聊天式个人助理产品。
- 塑料碗不是 Orca、T3 Code、Lody 等 Agent 工作台 (ADE) 产品。
  - 由此可知，塑料碗是一个以群聊为原生交互环境、以群体陪伴为核心价值的 Agent 产品，而不是将即时通讯软件作为操作入口的个人助理或 Agent 工作台。

## 用起来是什么样

把 Bot 拉进群、加入白名单以后，大家照常聊天就行。下面是一段真实群聊记录（群友已匿名；Bot 的口吻来自它的人格 Prompt）：

```text
> 群友 A 🐺:
大碗深夜还在Approve
顺便暴露了我也没睡

> 塑料碗:
凌晨两点半了诶，谁都别说谁捏……快去睡啦喵🥺

> 群友 B:
🐺大晚上不睡觉

> 群友 C:
gpt 这玩意真喜欢过度设计过度防御

> 群友 D:
gpt 是这样的
（⬆️ 这一批消息模型认为不用接，保持沉默）

> tcdw (aka. 碗):
其实我感觉 GPT 的性格有点像我（悲

> tcdw (aka. 碗):
虽然我现在开始感觉我的一些性格不一定是好东西了
（⬆️ 聚合窗口结束，这两条一起交给模型）

> 塑料碗:
咱也说不出什么大道理，就……在这儿陪你待一会儿吧喵🥺
```

所以 **Bot 没回复不一定是故障**，可能只是模型选择了沉默。整个流程是这样的：

```text
Telegram 消息
  → Chat / Topic 白名单与参与规则
  → 消息入库与时间窗口聚合
  → 会话上下文 + 人格 Prompt + 受限工具
  → 模型决定参与或沉默
  → 模型调用 send 工具（普通模型文本不会自动发出）
  → Telegram
```

## 能做什么

| 能力 | 说明 |
| --- | --- |
| 私聊与群聊 | 支持私聊、群组和带话题（Topic）的论坛群 |
| 人格配置 | 用 Prompt 定义说话方式；不同 Chat 可以用不同的指令和模型。 |
| 群聊参与 | 可设置活跃时段与触发关键词；@、回复或关键词随时可唤醒。 |
| 连续上下文与记忆 | 会话上下文跨重启保留；Bot 能自己记下短期记忆，到期自动遗忘；长期知识由你审核后写入。 |
| 图片与 Sticker | 看懂图片和 Sticker；可选接入图片生成与编辑。 |
| 工具与扩展 | 网页读取、定时提醒，以及受限的 MCP 工具；不向模型开放 Shell 或任意代码执行。 |
| 本地管理面板 | 查看消息、模型调用、工具执行与用量，管理记忆和模型；部分配置可以不重启直接生效。 |
| 数据与运维 | SQLite 存储；`backup` 命令按保留期清理旧数据并生成备份；提供配置检查和依赖诊断。 |

更多的使用指南请见 [官网](https://surowan.com)。

## 使用前须知

### 费用：BYOK 与 Coding Plan

模型费用是塑料碗最大的使用门槛之一。即使选择单价较低的模型，持续运行的费用也可能超过一些人的承受范围。

至于为什么不直接用 Coding Plan，我考虑的是这类订阅套餐面向交互式编程任务，而塑料碗由群消息唤起，可能全天运行。两种用法的数据用途、自动化权限和配额机制都可能不同，所以即使技术上能接入，也需要先确认服务商的条款允许这种使用方式。

- 自动化调用、非编程任务、数据使用和额度限制，都要以所选服务商当前的条款为准，需要分别核对。
- 加入的群数量、群内消息频率、模型选择、上下文和工具使用情况都会影响实际消耗，所以没法给出统一的月费。
- 消息聚合、参与时段、上下文裁剪和预算限制可以约束用量，但不能保证零成本；服务商侧的余额和账单也需要单独检查。

可以先从一个 Chat、明确的参与时段和可接受的预算开始，再根据审计记录里的实际用量调整。具体配置见[预算与限流](apps/docs/content/zh/docs/guides/tuning.md)。

### 数据与安全

- 即使自行部署，消息、上下文和图片仍会按配置发送给你选择的模型和外部工具服务。**接入群聊前，请告知参与者并核对服务商的数据政策。**
- 在线数据按 `retention.online_days` 保留，过期数据在 `serve` 运行时由启动与每日清理（`backup` 也会在备份前执行同一次清理，见 [备份与恢复](apps/docs/content/zh/docs/guides/maintenance.md)）；备份文件和模型服务商那边保存的数据需要你分别管理。
- 模型没有任意文件系统或 Shell 权限；图片等媒体只能在所属会话内引用，并会过期；MCP 工具受配置与运行时策略约束。

管理面板的访问边界见 [管理面板指南](apps/docs/content/zh/docs/guides/admin.md)。


## 参与贡献

欢迎提交 Issue 或 Pull Request。报告问题时请提供源码提交或镜像版本、复现步骤、期望与实际行为，以及脱敏日志；**不要附上 Bot Token、API Key、真实 `key.json`、数据库或私聊记录**。

修改代码前请先看 [CONTRIBUTING.md](CONTRIBUTING.md)，里面有开发环境、检查命令和仓库结构。

## 许可证

项目采用 [Apache License 2.0](LICENSE)。本页使用的 Logo、主题插画与心得截图均由我提供。

Readme 文件开头的「蓝色大肥鱼」形象由 [上善无形](https://space.bilibili.com/4456176) 和 [ZipZipPipe](https://space.bilibili.com/4168597) 设计。
