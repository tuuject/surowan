# Surowan - 20270101 按会话允许成员使用 /pause

## 背景

`/pause` 只有机器人管理员能用。群成员觉得 Bot 太吵时，得等管理员上线。2026-11 的 `feature/pause-by-members` 分支（`92cbe4a9`）做过这个功能，一直没有合并；之后 Bot 命令改成了共用的命令目录，回复扩到 11 种语言，Telegram 命令菜单按会话注册，还加入了 Discord，直接 cherry-pick 有 17 个文件冲突。这次在最新的 develop 上按原设计重写，旧分支保留。

## 主要变更

### 1. 配置

`telegram.chats[]` 和 `discord.chats[]` 新增可选布尔值 `pause_by_members`。不写或 `false` 都是仅管理员；`true` 时任何能识别身份的成员都能执行 `/pause`。两个平台都热加载。

- `/resume` 故意没有对应的设置：成员可以让 Bot 安静，只有管理员能让它重新说话。
- Telegram 私聊不能写这个字段（`src/platform/config/semantics.ts`）：私聊里唯一的成员可能把会话暂停后自己恢复不了。
- 旧分支只支持 Telegram，Discord 是这次补上的。

### 2. 权限判断

命令目录仍是唯一的权限来源。`/pause` 的条目声明 `openedBy: 'pause_by_members'`，所有读取方都经过 `commandTier`（`src/orchestration/bot-commands/catalog.ts`）：

```ts
export function commandTier(entry: BotCommandCatalogEntry, chat: ChatCommandSettings): BotCommandTier {
  return entry.openedBy !== undefined && chat[entry.openedBy] === true ? 'member' : entry.tier;
}
```

- `BotCommandService.refusal` 改为接收会话而不是平台，执行命令时读当前发布的配置。
- 匿名管理员和以频道身份发言的人没有个人账号，在已开放的群里会被要求改用个人账号。
- 成员暂停后看到的回复是「本 Bot 的管理员发送 /resume 可恢复」，不再提示一个自己用不了的命令。

### 3. 命令列表

- `/help` 在已开放的会话里把 `/pause` 归到成员命令。
- Telegram 命令菜单：会话的菜单和全局菜单不同才注册单独的 scope。原来只比较语言，现在比较菜单内容的指纹，所以中文群开放 `/pause` 后也会得到自己的菜单，关闭后删除。
- Discord 的命令列表全服务器共用一份，无法按频道区分，`/pause` 的说明改为「（默认仅管理员）」。

### 4. 管理面板与 Admin API

- 会话选项页「基本设置」新增开关，私聊不显示；会话列表的展开详情新增「谁能暂停」。
- 会话的创建和更新接口接受 `pause_by_members`：省略时保持原值，`false` 会删掉配置里的键，私聊返回 `400 invalid_body`。
- 概览页的「管理员暂停」改为「暂停的会话」，因为暂停的人不一定是管理员。

## 验证

```bash
pnpm run lint                 # exit 0
pnpm run check                # exit 0
pnpm test                     # 701 files，3970 passed，2 skipped
pnpm --filter surowan-admin-next run build   # exit 0
playwright test（除 30-dev-mock）             # 68 passed
playwright test 30-dev-mock --workers=1      # 4 passed
pnpm run docs:build           # exit 0
pnpm run docs:verify          # exit 0，158 个页面
```

界面拍了改前改后（桌面与手机、亮暗主题），另拍了英文。独立 QA 录了群组、Discord 频道和手机宽度三段流程，没有发现新开关的功能问题。它报告了两个会话选项页原有的问题，本次没有处理：

- 有未保存的修改时离开或刷新页面，不会提醒。
- 手机宽度下，保存后的提示会遮住保存栏约 4 秒。

未执行：没有在真实的 Telegram 和 Discord 里试过 `/pause`、`/resume` 和命令菜单的变化；没有用真机和 Chromium 以外的浏览器。

## 提交

```txt
6cb4346c Let a chat open /pause to its members
e3cc1caf chore: add member pause capture scenes
```
