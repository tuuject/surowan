# 工具索引

管理工具名由 Admin Panel 命令生成：`surowan_<command>`，空格与连字符变为下划线。管理工具的参数包含路径参数、查询参数、可选的 `body` 对象、需要时的 `if_match`，以及破坏性/计费操作的 `confirm`。`dry_run` 可预览请求。

## Invocation 与审计

| 工具 | 权限 | 用途 |
| --- | --- | --- |
| `surowan_invocation_list` | read | 列出 Invocation，支持 chat/state/host/model/search/at/from/to |
| `surowan_invocation_show` | read | 单条 Invocation 详情 |
| `surowan_invocation_prompts` | read | 当前 global/group prompt 模板 |
| `surowan_invocation_replay_preflight` | read | 免费重放预检 |
| `surowan_invocation_media` | read | 列出快照授权媒体 |
| `surowan_invocation_media_content` | read | 下载原始/预览媒体；图片返回 image，其余返回 base64 `resource.blob`，上限 16 MiB |
| `surowan_invocation_replay` | paid | 重放，真实调用模型；需 `confirm: true` |
| `surowan_invocation_tool_image` | read | 工具调用产生的图片；`tool_call_id` 与 `asset_id` 是字符串 |
| `surowan_context_message_image` | read | Context 消息图片；`asset_id` 是字符串 |
| `surowan_overview` | read | 总览 |
| `surowan_usage` | read | 用量序列 |
| `surowan_cost_list` | read | 永久支出账本明细，新的在前，支持 role/model/host/chat/from/to，带匹配行合计 `total_cost`；`invocation.available: false` 表示关联运行已被保留策略清理 |
| `surowan_cost_summary` | read | 最近 24h、7d、14d 或 30d（`range`）的支出分桶（`timezone` 决定按哪个时区切小时/日）与按用途、模型的分项 |
| `surowan_context_list` / `surowan_context_show` | read | Conversation Context |
| `surowan_message_list` / `surowan_message_show` | read | 消息与 Revision；`host` 缺省 `telegram`，`host: "discord"` 列 Discord，行里的 `telegram_*` 字段只对 Telegram 有值，Discord 用 `message_no` / `discord_message_id` / `host_chat_id`（ID 一律字符串） |
| `surowan_sticker_list` | read | Sticker 索引 |
| `surowan_alarm_list` / `surowan_alarm_cancel` | read / write | Alarm 查询与取消 |
| `surowan_recurring_alarm_list` / `surowan_recurring_alarm_get` / `surowan_recurring_alarm_targets` / `surowan_recurring_alarm_preview` | read | 循环闹钟列表、详情（最近 50 条触发记录）、可选目标与周期预览；preview 只计算不保存 |
| `surowan_recurring_alarm_create` / `surowan_recurring_alarm_update` / `surowan_recurring_alarm_run` | write+paid | 新建、编辑（含启停）与立即执行一次；需 `confirm: true`，update 的 `if_match` 是该循环闹钟的 `revision` |
| `surowan_recurring_alarm_delete` | write | 删除循环闹钟并抑制未投递的那次；需 `confirm: true` |
| `surowan_config_view` | read | 脱敏配置 |
| `surowan_models_list` | read | active 文本模型 |
| `surowan_key_show` | read | 当前 key 的权限 |
| `surowan_version_show` | read | 运行中的版本号与 Channel |
| `surowan_skill_read` | read | 不带参数，读取当前服务端的完整操作指南（Markdown） |
| `surowan_docs_index` | read | 按分类浏览当前版本的公开文档目录（不含正文） |
| `surowan_docs_search` | read | 按关键词搜索文档标题、章节与正文 |
| `surowan_docs_read` | read | 按文档 ID 读取正文，支持章节与分页 |

## 配置、模型与 Harness

| 工具 | 权限 | 用途 |
| --- | --- | --- |
| `surowan_config_apply` / `surowan_config_status` | write / read | 应用/查看配置 |
| `surowan_harness_show` / `surowan_harness_update` | read / write | agent 段调优 |
| `surowan_model_set` / `surowan_vision_set` / `surowan_thinking_level_set` | write | 全局模型与 thinking |
| `surowan_provider_list` / `surowan_provider_create` / `surowan_provider_update` / `surowan_provider_delete` | read / write | Provider 管理 |
| `surowan_provider_discover` / `surowan_provider_lookup_metadata` | write | Provider 模型发现 |
| `surowan_provider_health_check` | paid | 真实模型健康检查 |
| `surowan_model_add` / `surowan_model_update` / `surowan_model_delete` | write | Provider 模型列表 |
| `surowan_provider_preset_list` | read | 内置 Provider 预设 |
| `surowan_developer_show` / `surowan_developer_update` / `surowan_developer_clear_payloads` | read / write | Developer 页 |
| `surowan_search_show` / `surowan_search_update` | read / write | 网络搜索配置 |
| `surowan_decision_gate_show` / `surowan_decision_gate_update` | read / write | 入场闸门的全局设置（saved/active 与 `key_configured`；不回显密钥）与逐字段补丁；新明文存入 keychain，程序化凭据不能选用已有条目、也不能保留密钥改 `base_url` |
| `surowan_decision_gate_decisions` | read | 闸门决策行，最新在前，支持 chat/limit/offset/as_of；复核 shadow 数据的唯一手段 |
| `surowan_mcp_server_list` | read | 出站 MCP Server 列表：实时状态、连接摘要（stdio 只有程序名与参数个数，HTTP 有 URL 与 Header 名；URL 只给 origin 并带 `url_redacted` 标记，路径与查询可能携带密钥）、发现过的 Tool 与使用它的 Chat。`mcp_server_update` 回传读到的 origin 视为「URL 不变」，不算改地址 |
| `surowan_mcp_server_create` / `surowan_mcp_server_update` | write | 新增（仅 streamable_http，stdio 必须写进 config.jsonc）与编辑 MCP Server；stdio 只能改 Tool 选择、上限与策略；Header 走 SecretInput，程序化凭据改 url 必须同请求重交 Header |
| `surowan_mcp_server_delete` | write | 删除 MCP Server；有 Chat 显式绑定时 409 `mcp_server_in_use`，需 `confirm: true` |
| `surowan_chat_mcp` | write | 设置单个 Chat 的 MCP 绑定：`{ mode: "inherit" }`、`{ mode: "none" }` 或 `{ mode: "explicit", bindings: [...] }` |
| `surowan_telegram_show` / `surowan_telegram_token` / `surowan_telegram_token_clear` | read / write | Telegram token；`show` 还返回消息批次节拍的 `bucket_timing.saved` / `active`、是否处理其他 Bot 消息的 `process_bot_messages.saved` / `active` 与全局触发关键词的 `trigger_keywords.saved` / `active` |
| `surowan_discord_show` / `surowan_discord_token` / `surowan_discord_token_clear` | read / write | Discord token（热应用：保存即连接，没有重连工具；清除即停用且不产生警告）；`show` 还返回 `status`（含 `config_error` 的 `reason`：`unauthorized`、`token_unreadable`、`intent_missing`、`gateway_refused`）、`bucket_timing.saved` / `active`、`process_bot_messages.saved` / `active` 与 `trigger_keywords.saved` / `active` |
| `surowan_discord_bucket_timing` | write | Discord 消息批次节拍，规则同下，只作用于 `discord` 段 |
| `surowan_telegram_bucket_timing` | write | 消息批次节拍（`bucket_window_seconds` / `bucket_max_seconds` / `bucket_bump_seconds`，0–300 整数秒，后两项 `null` 删除）；热应用，只影响之后新开的批次，正在收集的批次保持原节拍；`max < window` 或超过非零 idle grace 时 422 |
| `surowan_telegram_bot_messages` / `surowan_discord_bot_messages` | write | 是否处理其他 Bot（Discord 还含 webhook）的消息，body 只能是 `{ process_bot_messages: boolean }`；热应用，值变化时中止该平台所有运行中的 Invocation（另一平台与 Playground 不受影响），与现值相同则什么也不写 |
| `surowan_telegram_trigger_keywords` / `surowan_discord_trigger_keywords` | write | 写该平台全局 `participation.trigger_keywords`，body 只能是 `{ trigger_keywords: string[] 或 null }`；服务端 trim、拒绝空串、按大小写不敏感去重，`null` 或 `[]` 删除字段且不留空 `participation` 对象；热应用，只写变化的字段，与现值相同则什么也不写 |
| `surowan_bot_admin_list` / `surowan_bot_admin_add` / `surowan_bot_admin_remove` | read / write | Bot 管理员 |
| `surowan_sticker_set_list` / `surowan_sticker_set_add` / `surowan_sticker_set_update` / `surowan_sticker_set_remove` | read / write | Sticker Set 与备注（`telegram.sticker_sets`，热应用）；`update` 只改 `alias`/`note`，Telegram 名称不可改；增删会中止运行中的 Telegram Invocation；`remove` 需 `confirm: true` |
| `surowan_restart` / `surowan_wake` / `surowan_session_cancel` | write | 进程与会话控制 |

## Chat、Prompt 与知识

| 工具 | 权限 | 用途 |
| --- | --- | --- |
| `surowan_chat_list` / `surowan_chat_create` / `surowan_chat_update` / `surowan_chat_delete` | read / write | Chat 与 Topic；`host` 缺省 `telegram`，`host: "discord"` 时 Chat ID 是 Snowflake 字符串、没有 Topic |
| `surowan_chat_participation` / `surowan_chat_proactive_reply` / `surowan_chat_group_memory` / `surowan_chat_decision_gate` | write | 单 Chat 覆盖 |
| `surowan_prompt_global_view` / `surowan_prompt_group_view` | read | 当前 Prompt |
| `surowan_prompt_versions` / `surowan_prompt_version_show` / `surowan_prompt_diff` | read | 版本历史与 diff |
| `surowan_prompt_save` / `surowan_prompt_restore` / `surowan_prompt_cancel_running` | write | Prompt 写入/恢复/取消运行 |
| `surowan_dictionary_list` / `surowan_dictionary_chats` / `surowan_dictionary_export` | read | 辞典读取 |
| `surowan_dictionary_create` / `surowan_dictionary_update` / `surowan_dictionary_delete` | write | 辞典词条 |
| `surowan_dictionary_settings_show` / `surowan_dictionary_settings_update` | read / write | 注入模式 |
| `surowan_dictionary_import_preview` / `surowan_dictionary_import_apply` | read / write | 批量导入 |
| `surowan_dictionary_merge_preview` / `surowan_dictionary_merge_apply` | paid / write | 辞典融合 |
| `surowan_tool_model_set` | write | 辅助模型 |
| `surowan_memo_list` / `surowan_memo_chats` / `surowan_memo_blob_content` | read | Memo Pad |
| `surowan_memo_create` / `surowan_memo_update` / `surowan_memo_delete` | write | Memo Pad 写入 |
| `surowan_group_memory_list` / `surowan_group_memory_messages` | read | 群聊记忆 |
| `surowan_group_memory_update` / `surowan_group_memory_delete` | write | 群聊记忆修改 |
| `surowan_warning_list` / `surowan_warning_read` / `surowan_warning_clear` | read / write | 警告 |

## 图片与 Playground

| 工具 | 权限 | 用途 |
| --- | --- | --- |
| `surowan_image_status` / `surowan_image_config_show` | read | 图片状态与配置 |
| `surowan_image_config_update` | write | 图片配置 |
| `surowan_image_model_list` / `surowan_image_model_endpoints` | read | 图片模型 |
| `surowan_image_prompt_list` / `surowan_image_prompt_show` | read | 生图 Prompt |
| `surowan_image_prompt_create` / `surowan_image_prompt_update` / `surowan_image_prompt_archive` | write | 生图 Prompt 管理 |
| `surowan_image_asset_list` / `surowan_image_asset_show` / `surowan_image_asset_content` | read | 参考图；list 可用 `source` 按来源筛选，取 `upload`（面板上传）、`chat`（群友上传）、`tool`（工具获取）、`generation`（AI 生成），多个值用逗号分隔 |
| `surowan_image_asset_upload` / `surowan_image_asset_update` / `surowan_image_asset_archive` | write | 参考图管理 |
| `surowan_image_generation_resolve` | read | 免费解析生成请求 |
| `surowan_image_generation_list` / `surowan_image_generation_show` | read | 生成记录；list 先用 `view: "summary"` 加 `q`/`status`/`source`/`model_id`/`input_asset_id`/`from`/`to` 定位，再用 show 读单条详情 |
| `surowan_image_generation_create` / `surowan_image_generation_retry` | write+paid | 真实生图 |
| `surowan_mouthpiece_draft` | paid | 嘴替草稿：`body.intent`（主人的意思，1–4000 字符）加可选 `body.material`（要回应的参考材料，至多 32000 字符），用全局 agent 模型与全局人格写成一条 Bot 口吻的话；计费，意思与材料会发给模型供应商；草稿只返回、不发布到任何 Chat，也不写 Context 或 Memo |
| `surowan_room_list` / `surowan_room_show` / `surowan_room_messages` | read | Playground 房间 |
| `surowan_room_create` / `surowan_room_participant_add` / `surowan_room_send` / `surowan_room_hold` / `surowan_room_capabilities` | write | 房间操作 |
| `surowan_room_asset_list` / `surowan_room_asset_upload` / `surowan_room_asset_content` | read / write | 房间图片 |
| `surowan_room_release` / `surowan_room_release_retry` | write+paid | Release 与重试 |
| `surowan_room_release_show` / `surowan_room_invocations` / `surowan_room_invocation_show` | read | Release 与房间审计 |

## 错误

- `forbidden`：权限不足；停止并请用户改 API key 模式。
- `config_conflict` / `prompt_conflict` / `dictionary_conflict`：并发修改；重新读取并重新确认。
- `invalid_body` / `invalid_query`：参数不符合端点契约；修正后重试，不要猜字段。
- `replay_unavailable` / `replay_scene_unavailable`：重放未接线或场景不可用；报告，不伪造输入。
- `confirmation_required`：破坏性或计费工具缺少 `confirm: true`。

`surowan_chat_participation` body 可选 active_windows、trigger_keywords 与 ask_only（Discord 是 at_only；至少一个）；省略保留，null 删除覆盖（trigger_keywords 也接受 [] 删除），ask_only false 退出全局 true。trigger_keywords 会 trim、拒绝空串并按大小写不敏感去重；删掉最后一个字段后整个 participation 会被移除。只接受群聊，保留其他参与字段。只写关键词不会开启时段门控，想要仅触发可唤醒请写 `active_windows: []`。
