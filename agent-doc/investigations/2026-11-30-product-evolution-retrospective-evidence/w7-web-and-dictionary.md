# W7：让塑料碗「看得懂群里在说什么」—— web_fetch 读推文与群聊黑话辞典

> 只读调查。所有 hash 均在 `git log` / `git show` 输出中亲眼核对；所有 Nowledge 引用给出 memory id / thread id + 消息 index + 事件日期。
> 标注约定：`[已证实]` 有直接来源；`[推断]` 无直接动机陈述，按依据推断；`[无法还原]` 未找到证据，如实留空。

## 一句话结论

W7-A：起点是用户 2026-08-25 在自己群里的一句自言自语（「说来我得考虑一下怎么让塑料碗能看推文」），22 小时后 web_fetch 落地；此后每次改动都由**真实使用痕迹**（Admin Panel 里审 Invocation 11465/11466、模型拿到的 HTML 前 32 KiB 全是噪音、真实站点编码）或**自动化审查/CI** 触发，而不是路线图推动，且它至今只解决「静态 HTML 抓取」，没有解决用户当初抱怨的懒加载长回复。W7-B：辞典的**动机无法还原**——仓库里「辞典」第一次出现就是 PRD 与实现同一天（2026-10-11），PRD 背景只有通用描述，Nowledge 全库搜不到任何「群友黑话被模型理解错」的一手事件；能证实的只有实现、边界与后续重构。

---

# 一、W7-A：web_fetch —— 从「看不了推文」到 Markdown 转换

## 时间线

| 日期 | 事件 | 类型 | 来源 |
| --- | --- | --- | --- |
| 2026-08-25 12:25–12:27（群内时间） | 用户 tcdw 在群里说「我一直在用 Obsidian Web Clipper，但是后来发现这玩意对于长回复的推文无能为力」，随后「（哦，说来我得考虑一下怎么让塑料碗能看推文」 | 用户思考 | thread `ext-openai-ntq6wxk` msg#6（粘贴的群聊记录），timestamp 2026-08-25T04:34:49Z |
| 2026-08-26 10:32 +0800 | `15350ecb` 新增 `src/web-fetch.ts`（335 行）+ 设计文档 §9.5 | 提交 | `git show --stat 15350ecb` |
| 2026-09-24 21:11 | `d935eb4c` 迁为第一个内置 Agent 插件（Epic 1） | 提交 | `git log -1 d935eb4c`；devlog `20260924-web-fetch-plugin.md` |
| 2026-09-26 02:19 | `5ff5cf9d` fake-ip 网段默认拒绝（opt-in）+ 封 6to4/Teredo | 提交 | `git log -1 5ff5cf9d`；devlog `20260926-web-fetch-fake-ip-opt-in.md` |
| 2026-09-30 20:41 | `ea37b976` 修复「所有公网 IPv4 被拦截」（自 8-26 起存在） | 提交 | `git show 15350ecb:src/web-fetch.ts` 含 `['::ffff:0:0', 96]`；devlog `20260930-web-fetch-markdown.md` |
| 2026-09-30 20:41 | `9382d86d` HTML 默认转 Markdown（Defuddle 0.19.5 今，当时钉 0.19.4） | 提交 | `git log -1 9382d86d`；`package.json:49` |
| 2026-09-30 20:59 | `2acfe954` 新增 `dangerously_allow_all_ip_addresses` | 提交 | `git show --stat 2acfe954` |
| 2026-09-30 21:28 | `b7fe184e` Accept 优先 `text/markdown`，`accept_markdown` 默认 true | 提交 | devlog `20260930-web-fetch-accept-markdown.md` |
| 2026-10-13 | `19f0a61b` 依赖升级把 defuddle 带到 0.19.5 | 提交 | `git log -S'"defuddle": "0.19.5"' -- package.json` |
| 2026-10-25 | Issue #35（外部贡献者 yayoinoyume）提内置 web_search 需求；同日 PR #36（同一作者，最终 CLOSED 未合并） | 反馈 | `gh issue view 35`、`gh pr view 36` |
| 2026-10-26 | 用户 PRD `doc/design/done/20261026-web-search.md` | 设计 | 文件存在；PR #38 描述引用 |
| 2026-10-27 | PR #38 `cbbbd9c4` 内置多厂商 web_search 合并 | 提交 | `gh pr view 38` |
| 2026-11-14 | `144bafa6` + PR #84 web_fetch 可看图 / `referer` | 提交 | `gh pr view 84`；devlog `20261114-web-fetch-images.md` |
| 2026-11-14 | `d3b06023` + PR #86 修复「丢弃失败响应体时吞掉拒绝原因」（CI run 43603953512） | 反馈 | `gh pr view 86` |
| 2026-11-15 | `bf5829a4` + PR #87 时效性问题优先 web_search、查询带当年年份 | 提交 | `gh pr view 87`；devlog `20261115-web-search-freshness.md` |
| 2026-11-24 | `f5c87ed2`/`b2e40f67` + PR #128 返回页面元数据（**由 Invocation 11465/11466 的真实事故触发**） | 反馈 | `gh pr view 128`；devlog `20261124-web-fetch-page-metadata.md` |
| 2026-11-27 | `6f180930` + PR #131 解码非 UTF-8 页面 | 提交 | `gh pr view 131`；devlog `20261127-web-fetch-legacy-charsets.md` |

## 七个问题

### 1. 当时的产品状态及原有设计

- 2026-08-26 之前项目**没有** web_fetch。技术设计文档 `agent-doc/design/20260815 塑料碗 Telegram Bot 技术设计.md` 里的 `§9.5 web_fetch` 是在 `15350ecb` 本身才被加进去的，同一次提交里连架构图 `INV --> WEB[web_fetch]` 一起加 `[已证实]`（`git show 15350ecb -- "agent-doc/design/*"`）。也就是说：没有先行的产品设计阶段，设计与实现同一天落地。
- 当时的安全基线是「Agent 没有通用 HTTP 能力」。同一份设计文档在 `15350ecb` 里把黑名单条目从「通用 HTTP client」改成「**不受限的**通用 HTTP client」，把「Agent 无 Bash、文件系统、通用 HTTP」改成「无 Bash、文件系统、**不受限的**通用 HTTP」`[已证实]`（同上 diff）。这次改动是显式放宽了一条原本写死的安全红线。
- 模型当时能看到的外部世界只有：Telegram 消息/媒体、Sticker 索引、受限 MCP Tool `[已证实]`（设计文档 §14 的 registry 黑名单）。
- 真实使用语境：群里在聊推文（长回复链、懒加载），用户自己用 Obsidian Web Clipper，对长回复推文无能为力 `[已证实]`（`ext-openai-ntq6wxk` msg#6）。

### 2. 真实使用中发生的事件或暴露的问题

1. **触发事件（8-25 群聊）**：用户先吐槽 Obsidian Web Clipper 抓不全长回复推文，自己诊断「用了什么懒加载的方案导致不能通过直接分析 dom 扒完整」，然后说出那句动机 `[已证实]`（`ext-openai-ntq6wxk` msg#6）。注意这是用户**自己的想法**，不是群友求助，也没有证据表明当时有具体哪条推文需要读。
2. **X 推文正文被截断**：web_fetch 把响应原文截到 32 KiB，X 页面正文前面全是脚本/样式/hydration，正文在裁剪时被切掉 `[已证实]`（memory `dd05a01f-f487-46de-a40b-00664f4b7e1b`，2026-09-30；devlog `20260930-web-fetch-markdown.md`「背景」：HTML 页面前 32 KiB 通常只有 head、脚本和导航）。
3. **SSRF 风险（自动化审查）**：open-code-review（session `d79a83a3-a8f1-4dea-83e0-86c7dab26187`）对 `web-fetch.ts` 报 2 条 high：`198.18.0.0/15` 无条件放行可被攻击者利用；IPv6 6to4/Teredo 内嵌 IPv4 绕过黑名单 `[已证实]`（devlog `20260926-web-fetch-fake-ip-opt-in.md`）。
4. **公网 IPv4 全被拦截（真实 bug，非线上故障）**：`BlockList` 的 `::ffff:0:0/96` 规则会参与 IPv4 查询匹配，自 `15350ecb` 起所有公网 IPv4 都被判为非公网。维护者环境开着 fake-ip 代理（DNS 落在 `198.18.0.0/15`，走 synthetic 放行分支），所以**一直没被发现**；是在为 Markdown 改动写测试时才炸出来 `[已证实]`（devlog `20260930-web-fetch-markdown.md`；`git show 15350ecb:src/web-fetch.ts` 确认黑名单里当时就有 `['::ffff:0:0', 96]`）。
5. **线上真实 Invocation（最强一手证据）**：2026-11-24，群友贴了一条 X 推文链接，Invocation 11465 用默认 Markdown 模式抓，只得到 1.9 KB 正文 + 4 张 `_normal.jpg` 头像，没有配图，Header 只有 `Title:`；被用户截图指出后，11466 改用 `raw: true` 才在 `<head>` 里找到 `og:image` 拿回 2048×1536 配图。结论是「看图通道没问题，缺的是图片链接」`[已证实]`（devlog `20261124-web-fetch-page-metadata.md`「背景」；PR #128 描述）。
6. **CI 失败（11-14）**：PR #84 合入后 Docker workflow `verify` 失败（run 43603953512），超大图片用例期望 `Image exceeds`，实收 `web_fetch failed: body must not be read`，原因是 Node 24.22.2 上对已 errored 的流 `cancel()` 会 reject 并盖掉拒绝原因 `[已证实]`（PR #86 描述）。
7. **旧编码网页读不了**：GBK/Big5/Shift_JIS/EUC-KR/windows-1251 页面与 RSS 一律 `invalid_text_encoding`，即使响应头或页面已声明编码 `[已证实]`（devlog `20261127-web-fetch-legacy-charsets.md`「背景」）。触发它的具体网页 `[无法还原]`。

### 3. 用户的思考与考虑过的方案（含被否决的方案）

- **用户自己的诊断路径**：懒加载 → DOM 抓不全 → 「开个无头浏览器自动滚一遍」/「直接扒官方公开的推文接口」（这是 8-25 群里模型给的建议，用户接了一句「分两种情况」：长回复链能应付，很多人回复的推文只能抓到屏幕当前显示的）`[已证实]`（`ext-openai-ntq6wxk` msg#6）。
- **实际实现没有走这条路**：web_fetch 是无 JS 的受限静态 GET `[已证实]`（设计文档 §9.5；devlog 明确「JS 渲染、登录页之类的复杂解析交给用户自己接的 MCP」）。因此用户原始痛点（长回复链、懒加载的后续回复）**至今未被内置能力解决** `[推断]`——依据：工具没有脚本执行/滚动能力，且产品边界明确拒收这一类需求（memory `dd05a01f`：「内置 web_fetch 只负责低成本、零配置、普通网页的读取」）。
- **被否决的方案（有明确记录）**：
  - **webforai 3.0.0**：实测表格里输出更脏（Wikipedia 25 KB vs Defuddle 12 KB）、116 包，且 `playwright-core` 是非 optional peer 被强制装上；选 Defuddle `[已证实]`（devlog `20260930-web-fetch-markdown.md` 选型表）。
  - **Defuddle 默认 `useAsync: true`**：会自己请求 `youtubei`、`api.fxtwitter.com`、`publish.twitter.com/oembed`，绕过地址校验与审计；实测空 YouTube/空 X 页面各发 3 个请求。改为 `useAsync: false` + 注入拒绝一切的 `fetch` 作第二道防线 `[已证实]`（同 devlog）。
  - **把 `allow_proxy_synthetic_addresses` 改名为 `allow_proxy_fake_ip_address`**：维护者问过，最终决定保留旧键 `[已证实]`（同 devlog）。
  - **引入 `is-cidr` 依赖**：讨论过，判断不需要 `[已证实]`（devlog `20260924-web-fetch-plugin.md`）。
  - **把内置 web_fetch 做成完整浏览器/爬虫**：明确拒绝，复杂抓取交给 MCP `[已证实]`（memory `dd05a01f`；devlog 同段）。
  - **新增独立工具分发体系 / 第三方插件加载**：插件化时明确不做，沿用 `execute` 的注册、校验、分发与审计 `[已证实]`（devlog `20260924-web-fetch-plugin.md`「背景」）。
- **11-24 用户对元数据的要求**：不是挑几个字段，而是「把 Defuddle 解析出来的元数据完整地返回给模型」`[已证实]`（devlog `20261124-web-fetch-page-metadata.md`）。

### 4. 最终设计决策及理由

- **边界**：无认证、无 method/Header/Cookie/Body/代理参数的受限 HTTP(S) GET；只接受绝对 URL、默认端口，拒 fragment 与 URL 凭据；DNS 解析后拒环回/私网/链路本地/文档/保留地址，并把连接固定到已校验 IP；最多 3 次跳转，每跳重校验；15 秒超时、32 KiB 结果、结果标不可信、`side_effect = false` 落审计 `[已证实]`（`git show 15350ecb -- "…技术设计.md"` §9.5）。
- **fake-ip 改为显式 opt-in**：理由是「攻击者可把自己域名解析到 `198.18.0.1`，若部署网络路由该网段即 SSRF」，与维护者确认后选「默认关闭、配置开启」；代价是依赖 fake-ip 的部署升级后必须改配置，否则**所有域名**都 `blocked_address` `[已证实]`（devlog `20260926-web-fetch-fake-ip-opt-in.md`）。
- **HTML 默认转 Markdown，`raw: true` 取原文**：理由是原文截断后只剩噪音；HTML 读取上限提到 2 MiB 再按 UTF-8 边界截到 32 KiB `[已证实]`（devlog `20260930-web-fetch-markdown.md`）。
- **Accept 优先声明 `text/markdown`**：网站支持内容协商时返回自己的 Markdown，质量优于本地抽取；`raw: true` 时不声明；`accept_markdown` 默认 true、restart-only `[已证实]`（devlog `20260930-web-fetch-accept-markdown.md`）。
- **`dangerously_allow_all_ip_addresses`（默认 false）**：维护者要求，用于信任部署访问自家 LAN；打开时同时改 Tool 描述，否则模型看到「private/local are rejected」就不试 `[已证实]`（devlog `20260930-web-fetch-markdown.md`；`git show 2acfe954`）。
- **产品边界定位**：内置能力只做「简单能用」，复杂解析交给 MCP `[已证实]`（devlog 原文「维护者对这个 Tool 的定位是『简单能用』」；memory `dd05a01f`）。
- **元数据全量返回的约束**：页面字段单行化防伪造 Header、截断（标题 300/描述 1000/其余 200）、`Preview image`/`Favicon` 必须过同一套 URL 校验、JSON-LD 超 4 KiB 截断、去掉 `parseTime` 以免同页两次抓取审计文本不同 `[已证实]`（PR #128 描述；devlog `20261124-web-fetch-page-metadata.md`）。

### 5. 对应 Git Commit / PR / 代码变化

| hash | 日期 | 标题 | 改了什么 |
| --- | --- | --- | --- |
| `15350ecb` | 2026-08-26 | Add web fetch functionality | 新增 `src/web-fetch.ts`(335 行)、`test/web-fetch.test.ts`(139 行)，注册进 `application.ts`/`doctor.ts`，同步架构文档与设计文档 §9.5 `[已证实]` |
| `d935eb4c` | 2026-09-24 | Move web_fetch into the first built-in agent plugin | 新建 `src/plugins/`（`definePlugin`/`loadPlugins`/`ToolAudit`），`git mv` 到 `src/plugins/web-fetch/`，`SystemResources` 挂载插件 Skill 目录；网络边界代码「一行未动」`[已证实]`（devlog） |
| `5ff5cf9d` | 2026-09-26 | Refuse fake-ip addresses and IPv6 transition prefixes in web_fetch | 新增 `web_fetch.allow_proxy_synthetic_addresses`；插件 scope 拿配置；黑名单加 `2001::/32`、`2002::/16` `[已证实]` |
| `ea37b976` | 2026-09-30 | Fix web_fetch blocking all public IPv4 addresses | 从黑名单删 `['::ffff:0:0', 96]`，补 IPv4 路径测试 `[已证实]` |
| `9382d86d` | 2026-09-30 | Convert web_fetch HTML to Markdown by default | 加 `defuddle@0.19.4`、`raw` 参数、`HTML_MAX_BYTES` 2 MiB、`useAsync:false` + `refuseFetch`、`details.format` `[已证实]` |
| `2acfe954` | 2026-09-30 | Add web_fetch option to allow all IP addresses | `dangerously_allow_all_ip_addresses` + `AddressPolicy` 重构 + Tool 描述条件切换 `[已证实]` |
| `b7fe184e` | 2026-09-30 | Ask web_fetch sites for Markdown first | `ACCEPT_MARKDOWN`、`text/markdown` 原样直通、`accept_markdown` 配置 `[已证实]` |
| `cbbbd9c4` | 2026-10-26 | Add built-in multi-provider web search | PR #38；web_search 只做发现，正文交给 web_fetch `[已证实]` |
| `144bafa6` | 2026-11-14 | Let web_fetch view images linked from pages | PR #84；`removeImages:false`、`image/*` 走 `ingestToolImage`、`referer`、`InvocationScope.storeToolImage`；拆成 address/transport/content/shared `[已证实]` |
| `d3b06023` | 2026-11-14 | Keep web_fetch refusals when discarding a failed body | PR #86；三处丢弃 body 改 `.catch(() => undefined)` `[已证实]` |
| `bf5829a4` | 2026-11-15 | Prefer web search for time-sensitive questions | PR #87；`3-capabilities.md` 新增 Web search 段 + `AGENT_PROMPT_VERSION` 13n→14n `[已证实]` |
| `f5c87ed2` | 2026-11-24 | Return page metadata from web_fetch HTML conversion | PR #128；Header 逐行列出 Defuddle 全部元数据 + `Preview image` `[已证实]` |
| `b2e40f67` | 2026-11-24 | Keep web_fetch metadata cuts and image hints accurate | PR #128 内 Codex review 的 3 条 low 修复 `[已证实]` |
| `6f180930` | 2026-11-27 | Decode non-UTF-8 pages in web_fetch | PR #131；新增 `charset.ts`，BOM → 头 → 文档声明，4 KiB 预扫描 `[已证实]` |

### 6. 上线后的实际表现与反馈

- **可证实的唯一线上使用记录**：Invocation 11465 抓 X 推文失败（无配图），11466 用 `raw: true` 绕过；用户通过截图指出问题 `[已证实]`（devlog `20261124-web-fetch-page-metadata.md`）。这既证明工具真的在群里被用来读推文，也证明「Markdown 默认」上线两个月的真实失误模式：正文拿到了，图片链接丢了。
- **量化表现** `[无法还原]`：没有找到任何成功率、失败码分布、调用次数之类的记录；本任务不允许读 `dev-data/`，因此也无法从审计表核对。
- **间接反馈**：三个月内连续三次围绕「模型真正需要什么」补功能（图片链接 #84、元数据 #128、编码 #131），其中 #128 明确来自线上 Invocation；#84 的动机是「用户希望转换出的 Markdown 保留图片链接」`[已证实]`（devlog `20261114-web-fetch-images.md`「背景」）。#131 的动机只有通用描述，具体是哪个网页/哪次对话促使 `[无法还原]`。
- **明确未验收的项**（devlog 自己列的「还没做的」）：9-24 装配链路只用 Faux Provider 测试覆盖，没在真实 `serve`/Telegram 里触发；9-30 的 Markdown 与 IPv4 修复「线上验收」未做；11-14 的真实网站 + 多模态验收未做；11-27 的部署实例 Telegram 验收未做 `[已证实]`（各 devlog 末尾「还没做的」段）。

### 7. 后续调整与可总结的经验

- **后续调整（按时间）**：插件化（9-24）→ fake-ip 默认拒绝（9-26）→ IPv4 bug + Markdown + 全放开开关（9-30）→ 站点自供 Markdown（9-30）→ 看图（11-14）→ 元数据（11-24）→ 编码（11-27）。趋势是把「读网页」从「拿一段文本」做成「拿正文 + 图片 + 元数据 + 正确编码」`[已证实]`（上述提交序列）。
- **用户/维护者自己说过的结论**：内置能力只做「简单能用」，复杂解析交给 MCP；「这个改动定位为通用网页读取能力增强，而不是专门的 X 集成」`[已证实]`（devlog `20260930-web-fetch-markdown.md`；memory `dd05a01f`）。
- **`[推断]` 三条经验**（依据已标注）：
  1. *安全默认值会先打断自己的部署*。fake-ip 从无条件放行改成默认拒绝，直接要求「使用 fake-ip 代理的部署升级后必须改配置并重启」，否则全站 `blocked_address`（devlog 明写的行为变化）。同时该 devlog 的「线上验收」未做，说明这一刀切下去没有先在真实部署上验。
  2. *测试环境特性会长期掩盖 bug*：IPv4 全拦截从 8-26 活到 9-30，正因为维护者环境是 fake-ip、走的是放行分支；原有「公网地址」用例也全用 IPv6（devlog：`2606:4700::1`），IPv4 路径从未被覆盖。依据是 devlog 对根因与被掩盖机制的自述。
  3. *「读网页」的真实需求会从正文一路扩到图片/元数据/编码*。形态上的证据是 #84/#128/#131 连续三次补丁，且 #128 由真实 Invocation 触发；但这三条是观察到的模式，没有用户明确表述「这就是经验」。

---

# 二、W7-B：群聊黑话辞典

## 时间线

| 日期 | 事件 | 类型 | 来源 |
| --- | --- | --- | --- |
| 2026-10-11 01:48 | `dd8d3a3b` 新增 `agent-doc/design/20261010 辞典系统.md`（524 行 PRD）——仓库里「辞典」二字首次出现 | 设计 | `git log --diff-filter=A`、`git log -S"辞典" --reverse` |
| 2026-10-11 14:38 | `d171e37f` 实现：58 文件 / +8120 行（store、工具、注入、融合、Admin 页、E2E、Tool Model） | 提交 | `git show --stat d171e37f` |
| 2026-10-13 | memory 记录文档系统分阶段规划（Self-Documenting Agent Harness），含「别名/术语不一致」的后续阶段设想 | 用户思考 | memory `e8b2d4b6-a3e1-455b-ba47-9295bb76e4f2` |
| 2026-10-14 00:55 | `83f322d4` 迁为插件：新增 `ContextInjector` 钩子，`src/context/dictionary*` → `src/plugins/dictionary/` | 提交 | `git log -1 83f322d4`；设计文档 `20261014 辞典插件化设计计划.md` |
| 2026-10-14 01:51 | `a77c99fe` 把注入器契约收紧到 builder 层并补测 | 提交 | `git log -1 a77c99fe` |
| 2026-10-14 15:32 | memory 记录「新产品边界认知」：辞典只做短术语映射，长领域知识交给文档系统 | 用户思考 | memory `e7cbcd22-b75b-44b7-9109-db6d51696e13` |
| 2026-10-16 | `ed7d99e5` 把该 PRD 归档到 `design/archived/` | 提交 | `git log --follow` |
| 2026-10-30/31 | `1b1bbd9d` 富消息匹配与 `match_text` 冻结快照（同一会话另有「Frozen dictionary matching via match_text」线程） | 提交 | `git log -1 1b1bbd9d`；Nowledge thread `omp-01a18d94-0441-73b6-b9a6-b0a99f4fa8ac` |
| 2026-11-07 | `dcb42cdd` 等：Admin 辞典页迁到 Koi 设计系统 | 提交 | `git log -- src/plugins/dictionary` |

## 七个问题

### 1. 当时的产品状态及原有设计

- 2026-10-11 之前，仓库里没有任何 辞典/词条 代码或文档；`git log -S"辞典"` 的第一个结果就是 `dd8d3a3b`（PRD）与 `d171e37f`（实现），同一天 `[已证实]`。
- 术语理解当时只能靠人格 Prompt 与通用记忆。PRD §1.1 的判断是「现有通用记忆机制不适合承担所有术语解释工作」`[已证实]`（`agent-doc/design/archived/20261010 辞典系统.md` §1.1）。
- 时间点值得注意：当时连「Memo Pad」都还没有（`b6be594d` 2026-10-30 才 Implement Memo Pad memory system phase 1），`doc/design/`（用户手写 PRD 目录）要到 2026-10-23 才出现（`f2995013` Add hand written PRD for Surowan file management）`[已证实]`（`git log --diff-filter=A -- doc/design`）。所以辞典 PRD 写在 `agent-doc/design/`，按仓库后来确立的约定属于 **AI 直出文档**，标题里的「产品需求文档」并不等于「用户逐条审过的 PRD」。

### 2. 真实使用中发生的事件或暴露的问题

- **`[无法还原]`**。没有找到任何「群友的某个黑话/昵称被塑料碗理解错」的一手事件：
  - PRD「背景」只有通用描述（群聊常用昵称、缩写、黑话、内部梗，模型预训练知识可能理解不了），没有任何具体词、具体群、具体对话 `[已证实]`（PRD §1.1）。
  - Nowledge 全库检索（关键词：辞典、黑话、别名、昵称、听不懂、梗、词条、词汇，含 memory 语义检索与 thread 全文检索）**只命中** memory `e7cbcd22`（2026-10-14，事后提炼）与 `e8b2d4b6`（2026-10-13，文档系统规划），没有任何用户自己描述「它把 X 理解成了 Y」的记录 `[无法还原]`。
  - `/threads` 全文 grep「辞典/词条/黑话」命中的都是后来的实现与文档引用，没有 2026-10-09～10-11 的设计会话（thread 列表中也没有 10-10/10-11 的条目）。
- 有一件**能证实但不属于「黑话」范畴**的相邻事件：2026-08-25 群里，塑料碗把用户说的「peer pressure」自行补成「搞 AI 的 peer pressure / 比谁烧 token」，导致整个群聊顺着错误框架漂走 `[已证实]`（thread `ext-openai-ntq6wxk` msg#6/#7）。这是「语义误解」而不是「词条不懂」，且事件早于辞典 6 周，**没有任何来源把它与辞典关联起来** `[推断]`（依据：PRD 与 memory 均未提及）。

### 3. 用户的思考与考虑过的方案（含被否决的方案）

- **PRD 明确列出的非目标（即否决的方案）**：向量数据库/语义检索/RAG、自动从全部聊天历史挖掘新词、完整 Smart Import 工作流、复杂词条版本管理或审批工作流、用辞典替代人物记忆与一般长期记忆 `[已证实]`（PRD §1.3）。
- **匹配方式**：明确选「精确字符串匹配」，允许在较长消息里命中完整词条，不做整句匹配 `[已证实]`（PRD §4.1）；大小写敏感、字面匹配 `[已证实]`（PRD §4.3）。
- **冲突处理**：允许冲突共存，冲突不是数据错误，不阻断写入/查询/注入 `[已证实]`（PRD §5.2/§5.3）。
- **注入策略**：同时支持「工具主动查询」与「自动注入」，因为「较强模型可能能主动判断何时查询，较弱模型可能需要预先提供」；三档 `off`/`on_demand`/`aggressive`，`aggressive` 的具体范围留到实现阶段 `[已证实]`（PRD §8.1/§8.2）。
- **模型能力边界**：Agent 只能创建/修改当前群词条，不能写全局、不能提升作用域，且「不能仅依赖模型遵守提示词」，工具层必须校验 `[已证实]`（PRD §7.2/§7.3）。
- **插件化时刻意不做的事**：插件自带表定义与迁移、插件自带配置 Schema、通用 Admin 路由钩子（沿用 alarm 先例直接 import）、改 Admin 前端/API/文案 `[已证实]`（`20261014 辞典插件化设计计划.md`「非目标」）。选辞典做第一个验证插件，理由是「用到的扩展点最全」`[已证实]`（同文档「背景」）。
- **事后形成的产品边界（用户结论）**：辞典主要提供群内黑话、昵称、别名等**短术语**映射；较长的领域知识、API 文档、操作说明应放进文档系统；即使是几百个领域词，也不应默认都塞进辞典 `[已证实]`（memory `e7cbcd22`，2026-10-14，原话摘录：「单群特殊黑话词典总量一般仅十几 KB」）。
- **被否决的性能担忧**：用户认为单群词典通常只有十几 KB，暂不认为 `String.includes()` 暴力匹配带来显著性能压力 `[已证实]`（同一 memory）。
- **命名/分词类方案**：没有找到任何关于分词、向量、模糊匹配的讨论记录 → 只能按 PRD 的「非目标」理解为被排除 `[推断]`。

### 4. 最终设计决策及理由

- **作用域**：Global + Group 两层；群作用域按 Chat 隔离，同群 Forum Topic 共用；私聊只读全局 `[已证实]`（PRD §2.1/§2.3；`agent-doc/dictionary.md`）。
- **匹配实现**：字面子串匹配，额外容忍汉字/ASCII 字母数字之间的水平空白（`AB钙` ≡ `AB 钙`），其余空格与换行不忽略；先做原样 `includes` 再退回规范化比较 `[已证实]`（`src/plugins/dictionary/match.ts:100-110`）。
- **注入去重**：注入行带 `- [id rN]` 标签，下一批只在「保留 transcript 里仍存在相同 id+revision 标签」时跳过；词条更新产生新 revision 即刷新；GC 淘汰后可重注入；**不用**永久的「已注入」数据库标记 `[已证实]`（`src/plugins/dictionary/injection.ts:13-16,49-60,122-129`；PRD §8.4）。
- **注入模式**：`off` / `on_demand`（默认）/ `aggressive`（预加载整本有效辞典）`[已证实]`（`injection.ts:153,195`；用户指南 `apps/docs/content/zh/docs/guides/knowledge.md`）。
- **冲突**：按「全局 + 本群」的有效辞典检查规范化后相同的 Term/Alias，只报告不阻断 `[已证实]`（`agent-doc/dictionary.md`）。
- **融合**：Tool Model 只产建议，管理员确认后才写库，保存结果与删除来源在同一事务 `[已证实]`（PRD §6；`agent-doc/dictionary.md`）。
- **理由层面**：PRD 给出的只有「不同模型能力不同」「通用记忆不适合承担术语解释」两条通用理由，没有引用具体事故 `[已证实]`（PRD §1.1/§8.1）。

### 5. 对应 Git Commit / PR / 代码变化

| hash | 日期 | 标题 | 改了什么 |
| --- | --- | --- | --- |
| `dd8d3a3b` | 2026-10-11 | Create 20261010 辞典系统.md | 新增 524 行 PRD（作用域、词条、匹配、冲突、融合、工具、注入、导入导出、Tool Model）`[已证实]` |
| `d171e37f` | 2026-10-11 | Implement scoped dictionary and tool model | 58 文件 / +8120 行：迁移 `034_dictionary.sql`、`src/context/dictionary-{format,injection,merge}.ts`、3 个工具、Admin 页 + 两个新 E2E、Tool Model 配置、文档 `[已证实]`（无 body、无 PR） |
| `83f322d4` | 2026-10-14 | Add context injection hook and migrate the dictionary plugin | 新增通用 `ContextInjector` 钩子；`git mv` 全部辞典代码到 `src/plugins/dictionary/`，`ContextBuilder`/`AgentRuntime` 去掉辞典专用分支 `[已证实]` |
| `a77c99fe` | 2026-10-14 | Tighten the context injector contract and test it at the builder | 注入器契约移到 `src/context/context-injector.ts`，测试改到 builder 层 `[已证实]` |
| `1b1bbd9d` | 2026-10-31 | Fix rich message matching and spoiler preservation | 按需匹配改用快照里的 `match_text`（可见原文），不用渲染后 Markdown `[已证实]`（提交标题 + 当前 `agent-doc/dictionary.md`） |

- 辞典**没有 PR**：`gh pr list --search dictionary` 无对应条目，`d171e37f` 直接落在 develop 上；这与「PR 流程 2026-10 才启用」不冲突（同期已有外部 PR #5/#6/#7），只能说明这次是直接提交 `[已证实]`（`gh pr list` 输出、`git log --first-parent`）。

### 6. 上线后的实际表现与反馈

- **使用情况、命中率、误命中、用户反馈**：全部 `[无法还原]`。没有 devlog（`agent-doc/devlogs/` 里没有任何辞典条目），没有 issue/PR 讨论，Nowledge 里也没有用户描述「辞典帮上了/还是搞错了」的记录。
- 能证实的只有**维护行为**：上线 3 天后即重构为插件（`83f322d4`），19 天后修富消息匹配（`1b1bbd9d`），11-07 迁到 Koi 设计系统（`dcb42cdd` 等）`[已证实]`（git log）。这只能说明它被持续维护，不能说明它被有效使用 `[推断]`。
- `1b1bbd9d` 的动机：Telegram 快照里渲染后的 Markdown 与原文不同（链接目标、按钮、媒体占位），用渲染文本匹配会漏/错；因此冻结 `match_text` `[已证实]`（`agent-doc/dictionary.md` 的「Telegram 的按需匹配使用冻结快照中的可见原文」）。是否真的发生过一次具体误匹配事件 `[无法还原]`。

### 7. 后续调整与可总结的经验

- **调整**：核心化 → 插件化（10-14）→ 冻结快照匹配（10-30/31）→ Admin 视觉统一（11-07）→ 公开版文档整合（11-23 前后的中英文档）。模型可见行为在插件化时被刻意保持「不变」`[已证实]`（插件化设计文档「目标 3」）。
- **用户自己说过的结论**：
  - 辞典只做短术语，长领域知识进文档系统；词典总量小，暴力匹配可接受 `[已证实]`（memory `e7cbcd22`）。
  - 辞典解释属于数据，不能授予工具权限、不能替代人格 Prompt `[已证实]`（用户指南 `knowledge.md` 与 `agent-doc/dictionary.md` 的表述）。
- **`[推断]` 两条经验**（依据已标注）：
  1. *「群聊黑话」这类需求，在没有具体事故的情况下也能被整套实现出来*——PRD 背景是类型化描述而非案例（PRD §1.1），实现却在同一天跟上了 8120 行。风险是：没有事故锚点，就没有验收标准，于是「上线后表现」这一层至今没有任何记录（本报告第 6 问为空）。依据是 git 时间线与文档检索结果。
  2. *去重状态必须挂在真历史（id+revision 标签 + 保留段）上，而不是独立标记*——PRD §8.4 与实现、以及后来的 `match_text` 冻结都在同一个方向上加约束。依据是 PRD 措辞与代码注释。

---

## 证据等级汇总

### 已证实

- web_fetch 的动机句出自用户本人在 2026-08-25 群聊中的发言；原文是「（哦，说来我得考虑一下怎么让塑料碗能看推文」，紧邻的上下文是 Obsidian Web Clipper 抓不全长回复推文与懒加载 `[已证实]`（thread `ext-openai-ntq6wxk` msg#6）。
- 从该发言到 `15350ecb` 落地相隔约 22 小时；该提交无 body、无 PR，同时把设计文档 §9.5 与安全黑名单条目从「通用 HTTP client」改成「不受限的通用 HTTP client」`[已证实]`（`git show 15350ecb`）。
- web_fetch 至今只做无 JS 的静态抓取，复杂解析交给 MCP；用户原始痛点（长回复链/懒加载）未被内置能力解决 `[已证实]`（devlog 与 memory `dd05a01f` 的边界表述）——「未解决」这一点是 `[推断]`（依据同上）。
- 公网 IPv4 全拦截是自 `15350ecb` 起就存在的 bug，被维护者自己的 fake-ip 环境掩盖，9-30 写测试时才发现；`2acfe954` 不是修复而是新增全放开开关 `[已证实]`（devlog `20260930-web-fetch-markdown.md`；`git show 15350ecb:src/web-fetch.ts`）。
- 9-26 的 fake-ip 默认拒绝源自 open-code-review 的 2 条 high（session `d79a83a3-…`），与维护者确认后选 opt-in，代价是 fake-ip 部署必须改配置 `[已证实]`（devlog）。
- PR #128 由真实线上 Invocation 11465/11466 触发（群友 X 推文配图丢失，用户截图指出，11466 用 `raw:true` 找到 `og:image`）`[已证实]`（devlog `20261124-web-fetch-page-metadata.md`；PR #128 描述）。
- PR #86 由 PR #84 合入后的 Docker CI 失败（run 43603953512）触发，与产品行为无关 `[已证实]`（PR #86 描述）。
- 辞典的 PRD 与实现同一天落地（`dd8d3a3b` 01:48 → `d171e37f` 14:38，2026-10-11），仓库中「辞典」首次出现即该 PRD `[已证实]`（`git log -S`）。
- 辞典的实现细节与 memory `e7cbcd22` 的描述一致：字面 `includes` + 盘古空白规范化、id+revision 去重、与文档系统的边界 `[已证实]`（`src/plugins/dictionary/match.ts`、`injection.ts`、`agent-doc/dictionary.md`）。
- 辞典没有 PR，直接提交在 develop 上 `[已证实]`（`gh pr list --search dictionary` 无对应、`git log`）。

### 基于证据的推断

- *用户 8-25 的想法直接导致 8-26 的 web_fetch 实现*：依据是 22 小时的时间相邻、功能主题完全一致（「看推文」），且该提交同时新增了安全黑名单的例外条款（说明是为这个能力专门铺路）。提交信息本身没有写动机。
- *非 fake-ip 部署在 2026-08-26～09-30 期间完全无法用 web_fetch 访问只有 IPv4 的站点*：依据是 devlog 对根因的描述与「没有 fake-ip 的部署上，web_fetch 对只有 IPv4 结果的域名全部返回 `blocked_address`」；但没有任何用户报告或审计数据可核对，故不列为已证实。
- *辞典的需求来源是「群里的称呼与黑话让模型读不懂」这类通用判断，而非某次具体误解*：依据是 PRD 背景无案例、全库检索无事件、PRD 与实现同日。
- *辞典上线后是否真的被使用无法判断*：依据只有后续重构提交，没有使用数据。

### 无法还原

- 辞典的**真实动机事件**：哪个词、哪个群、哪次误解促成了这个功能。
- 2026-10-09～10-11 之间是否存在一次设计会话（Thread 列表中该日期段没有条目）。
- PR #84（看图）与 PR #131（编码）各自对应的**具体网页或对话**：devlog 的「背景」只写到「用户希望…」与通用编码问题。
- web_fetch 的任何量化上线表现（调用量、失败码分布、成功率）。
- `2acfe954` 之前是否有部署真的踩到 IPv4 全拦截（没有 issue、没有用户报告）。
- 辞典上线后的实际命中/误命中情况与用户评价。

## 协调者提供的线索中，核查后不成立或有出入的

1. **「2026-08-25 Nowledge 线程 `ext-openai-ntq6wxk` …用户原话『哦，说来我得考虑一下怎么让塑料碗能看推文』」——成立，但漏了更值钱的上下文。** 原文是「（哦，说来我得考虑一下怎么让塑料碗能看推文」（多一个全角括号），且它前面紧邻的两条才是真正的痛点描述：「我一直在用 Obsidian Web Clipper，但是后来发现这玩意对于长回复的推文无能为力」「似乎是用了什么懒加载的方案导致不能通过直接分析 dom 扒完整」`[已证实]`（msg#6）。另需注意这句话是用户**在自己群里说的**，不是群友请求。
2. **「`2acfe954`（这是不是一次真实线上故障？由什么部署环境触发？）」——不是线上故障。** 该提交是新增 `dangerously_allow_all_ip_addresses` 开关，不是修复。真正的修复是 `ea37b976`（同一批），它修的是自 `15350ecb` 起就存在的 `::ffff:0:0/96` BlockList bug；bug 是在**为 Markdown 改动写测试时**发现的，被维护者本机的 fake-ip 代理（Clash/Surge 把域名解析到 `198.18.0.0/15`，走 synthetic 放行分支）掩盖。真正受影响的部署环境是「**没有** fake-ip 代理」的环境 `[已证实]`（devlog `20260930-web-fetch-markdown.md`）。
3. **「Issue #35 / PR #36（外部贡献者提的 web_search 需求）→ PR #38」——大体成立，细节有两处出入。** #35 是 **Issue**（不是 PR），2026-10-25 由外部贡献者 yayoinoyume 提；#36 是同一作者的同名 PR，状态 **CLOSED（未合并）**；#38 是 tcdw 自己的实现（2026-10-27 合并），实现的是用户 PRD `doc/design/done/20261026-web-search.md`，PR 描述写的是 `closes #35`。所以不是「#36 改成 #38 后合并」`[已证实]`（`gh issue view 35`、`gh pr view 36`、`gh pr view 38`）。
4. **「后续：PR #84 … 各由什么真实网页/事件触发？devlog 里有没有写」——答案分层。** #128 有一手事件（Invocation 11465/11466 + X 推文 + 用户截图），是三个里唯一有真实线上痕迹的；#84 只写到「用户希望转换出的 Markdown 保留图片链接」，没有具体网页；#86 **不是产品事件**而是 CI 失败（run 43603953512）；#131 的 devlog 背景是通用描述，具体站点 `[无法还原]`（验证段落里的阿部宽主页/水木社区只是临时脚本实测，不是触发源）。
5. **「提交 `d171e37f`（2026-10-11）、`83f322d4`（2026-10-14）、`a77c99fe`」——全部成立**，hash 与日期完全对上；补一条：`a77c99fe` 只有 `Co-Authored-By: Claude Opus`，没有正文说明动机 `[已证实]`。
6. **「归档设计 `20261010 辞典系统.md`」——文件存在，但把它当「已确认的产品意图」会有偏差。** 它位于 `agent-doc/design/`（按仓库约定是 AI 直出、未经用户审核的文档），且当时 `doc/design/`（用户手写 PRD 目录）还没建立（首个文件 2026-10-23）。文档标题自称「产品需求文档」，但没有证据表明它经过逐条审核 `[已证实]`（`git log --diff-filter=A -- doc/design`）。
7. **「辞典的真实动机：哪些群聊黑话/昵称让模型理解错了？」——无法还原。** 关键词（辞典、黑话、别名、昵称、听不懂、梗、词条、词汇）在 memory 与 thread 全文里都只命中事后提炼（`e7cbcd22`、`e8b2d4b6`）与实现引用，没有一手事故记录。
8. **「Nowledge 线程 `ext-openai-nqyrq1g`（叙事惯性）是否与辞典动机有关」——无证据，不应关联。** 该线程标题为「群聊叙事惯性分析」，事件日期 2026-08-27，内容是塑料碗把群友刚建立的叙事框架继续往前滚、自行补剧情；全文不含「辞典/词条/黑话/术语」任何一项，时间上也早于辞典 6 周 `[已证实]`（`nmem t show ext-openai-nqyrq1g`）。

## 来源清单

**Git（develop）**
- `15350ecb` 2026-08-26 Add web fetch functionality
- `d935eb4c` 2026-09-24 Move web_fetch into the first built-in agent plugin
- `5ff5cf9d` 2026-09-26 Refuse fake-ip addresses and IPv6 transition prefixes in web_fetch
- `ea37b976` 2026-09-30 Fix web_fetch blocking all public IPv4 addresses
- `9382d86d` 2026-09-30 Convert web_fetch HTML to Markdown by default
- `2acfe954` 2026-09-30 Add web_fetch option to allow all IP addresses
- `b7fe184e` 2026-09-30 Ask web_fetch sites for Markdown first
- `19f0a61b` 2026-10-13 Upgrade dependencies…（defuddle 0.19.5）
- `cbbbd9c4` 2026-10-26 Add built-in multi-provider web search
- `144bafa6` 2026-11-14 Let web_fetch view images linked from pages
- `d3b06023` 2026-11-14 Keep web_fetch refusals when discarding a failed body
- `bf5829a4` 2026-11-15 Prefer web search for time-sensitive questions
- `f5c87ed2` / `b2e40f67` 2026-11-24 web_fetch page metadata（含 review 修复）
- `6f180930` 2026-11-27 Decode non-UTF-8 pages in web_fetch
- `dd8d3a3b` 2026-10-11 Create 20261010 辞典系统.md
- `d171e37f` 2026-10-11 Implement scoped dictionary and tool model
- `83f322d4` 2026-10-14 Add context injection hook and migrate the dictionary plugin
- `a77c99fe` 2026-10-14 Tighten the context injector contract and test it at the builder
- `1b1bbd9d` 2026-10-31 Fix rich message matching and spoiler preservation
- `ed7d99e5` 2026-10-16 Archive inactive design docs to design/archived
- `f2995013` 2026-10-23 Add hand written PRD for Surowan file management（doc/design 起点）

**PR / Issue（tuuject/surowan）**
- Issue #35 `[Feature Request] 支持内置多厂商网络搜索能力（web_search）`（yayoinoyume，2026-10-25，CLOSED）
- PR #36 `feat: 支持内置多厂商网络搜索能力`（yayoinoyume，CLOSED 未合并）
- PR #38 `Add built-in multi-provider web search`（merged 2026-10-27）
- PR #84 `Let web_fetch view images linked from pages`（merged 2026-11-14）
- PR #86 `Keep web_fetch refusals when discarding a failed body`（merged 2026-11-14）
- PR #87 `Prefer web search for time-sensitive questions`（merged 2026-11-15）
- PR #128 `Return page metadata from web_fetch HTML conversion`（merged 2026-11-24）
- PR #131 `Decode non-UTF-8 pages in web_fetch`（merged 2026-11-27）

**仓库文档**
- `agent-doc/devlogs/20260924-web-fetch-plugin.md`
- `agent-doc/devlogs/20260926-web-fetch-fake-ip-opt-in.md`
- `agent-doc/devlogs/20260930-web-fetch-markdown.md`
- `agent-doc/devlogs/20260930-web-fetch-accept-markdown.md`
- `agent-doc/devlogs/20261026-web-search.md`
- `agent-doc/devlogs/20261114-web-fetch-images.md`
- `agent-doc/devlogs/20261115-web-search-freshness.md`
- `agent-doc/devlogs/20261124-web-fetch-page-metadata.md`
- `agent-doc/devlogs/20261127-web-fetch-legacy-charsets.md`
- `agent-doc/design/archived/20260815 塑料碗 Telegram Bot 技术设计.md`（§9.5 为 2026-08-26 追加）
- `agent-doc/design/archived/20261010 辞典系统.md`
- `agent-doc/design/archived/20261014 辞典插件化设计计划.md`
- `doc/design/done/20261026-web-search.md`
- `agent-doc/dictionary.md`、`apps/docs/content/zh/docs/guides/knowledge.md`
- 代码：`src/plugins/dictionary/{match,injection,tools}.ts`、`package.json:49`

**Nowledge Mem**
- thread `ext-openai-ntq6wxk`（Peer pressure 调适）msg#6，事件 2026-08-25——用户粘贴的群聊记录与「看推文」动机句
- thread `ext-openai-nqyrq1g`（群聊叙事惯性分析）2026-08-27——已核查，与辞典无关联
- thread `omp-01a18d94-0441-73b6-b9a6-b0a99f4fa8ac`（Frozen dictionary matching via match_text in Telegram snapshots）
- memory `dd05a01f-f487-46de-a40b-00664f4b7e1b`（2026-09-30）web_fetch 读 X 推文、Defuddle、产品边界
- memory `e7cbcd22-b75b-44b7-9109-db6d51696e13`（2026-10-14）辞典实现与文档系统边界
- memory `e8b2d4b6-a3e1-455b-ba47-9295bb76e4f2`（2026-10-13）文档系统分阶段规划（别名/术语不一致属后续阶段）

**未能访问**
- `dev-data/`（按约束不读）→ 因此 web_fetch 调用量、辞典词条实际内容与命中情况均无法核对。
