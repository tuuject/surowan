# Surowan - 20261210 消息列表的计数与分页只读过滤所需的表

## 背景

线上 Admin Panel 的 `GET /api/messages?limit=25&offset=0` TTFB 约 4 秒。实现在 `src/ingress/admin/audit/messages.ts` 的 `listMessages`，一次请求跑三条 SQL：

1. `SELECT max(id) FROM messages` 取快照 token，走 rowid，0.1 ms。
2. 计数：`count(*) FILTER (...)`，FROM 子句是完整的 `MESSAGE_FROM`，也就是 `messages` 依次 JOIN `conversations`、`chats`，LEFT JOIN `message_revisions`、`senders`、`discord_message_numbers`。
3. 取页：`MESSAGE_SELECT`（同样的六表 JOIN，加 `revision_count`、`media_count` 两个相关子查询）`ORDER BY m.id DESC LIMIT 25`。

用 `SqliteStore.open` 建一个跑完全部迁移的库，造 100 万条消息（50 个 Telegram 群、10 个 Discord 频道，每条一个 revision，每 10 条带一个 media），复现结果如下：

- 计数在每条消息上都要回表 `messages` 取 `conversation_id`，再按主键查 `conversations`、`message_revisions`、`senders`、`discord_message_numbers` 四张表，Telegram 范围 833,330 条，耗时 2,931 ms。这四个 JOIN 对计数没有作用：`conversation_id` 是 NOT NULL 外键，三个 LEFT JOIN 都落在唯一键上，每条消息恰好匹配一行，但 SQLite 并没有把它们消掉。
- 代码里从不执行 `ANALYZE` / `PRAGMA optimize`，线上库没有 `sqlite_stat1`。没有统计信息时，规划器先按 `chats_host_chat_id_key (host_kind=?)` 取 chats，再经 `messages_chat_message_no_key` 取出该 host 的全部消息，然后 `USE TEMP B-TREE FOR ORDER BY`。排序前每一行都要做完六表 JOIN、算完两个子查询，取一页耗时 2,989 ms。跑过 `ANALYZE` 的库会改走 `m` 的 rowid 倒序扫描，只需 0.3 ms，所以这一半的慢只在没有统计信息时出现，而线上正是这种情况。

两条 SQL 加起来，默认首页在无统计信息的库上要 5,928 ms，`offset=50000` 要 6,670 ms。

## 主要变更

### 1. 计数与选页只 JOIN 过滤条件用到的表

`src/ingress/admin/audit/messages.ts:95` 新增过滤专用的 FROM：

```ts
const FILTER_FROM = sql`FROM messages m JOIN chats ch ON ch.id = m.chat_id`;
const SEARCH_FILTER_FROM = sql`${FILTER_FROM} LEFT JOIN message_revisions r ON r.id = m.current_revision_id`;
```

过滤条件只读 `ch.host_kind`、`ch.host_chat_id`，搜索时再读 `r.text`、`r.caption`。其余 JOIN 每条消息恰好匹配一行，去掉它们不会改变匹配到哪些消息。只剩 `messages` 和 `chats` 后，计数直接在覆盖索引 `messages_chat_message_no_key`（`chat_id, message_no`，隐含 rowid）上完成，不再回表。

### 2. 先选出一页的 id，再装配完整的行

`src/ingress/admin/audit/messages.ts:160`：

```ts
  const page = sql`SELECT m.id ${from} ${whereSql([...conditions, snapshot.within])} ORDER BY m.id DESC LIMIT ${BigInt(window.limit)} OFFSET ${BigInt(window.offset)}`;
  const rows = orm.all<MessageListRow>(sql`${MESSAGE_SELECT} WHERE m.id IN (${page}) ORDER BY m.id DESC`);
```

没有统计信息时，内层查询仍可能走 chats 优先再排序，但排序的只是覆盖索引上的裸 id。六表 JOIN 和两个相关子查询只对选中的 25 行执行。有统计信息时，内层查询走 rowid 倒序，同样很快。

考虑过的另一种写法是用 `CROSS JOIN` 强制 `messages` 作外层、按 rowid 倒序扫描，首页可以压到 0.3 ms。但查一个很久没说话的小 chat 时，它会把整张 `messages` 表扫一遍。现在的写法最坏情况是给该过滤范围内的全部 id 排一次序，有上界，所以选了它。

### 3. 回归测试

`test/admin/message-audit.test.ts:65` 新增一条测试，覆盖以下行为：倒序分页（`limit` / `offset`）、编辑过的消息只计一次且 `revision_count` 为 2、搜索只匹配当前 revision、`as_of` 快照下 `total` 不变而 `new_count` 增加。这条测试在改动前后的代码上都通过，锁住的是行为本身，不依赖具体实现。

## 验证

用临时脚本（未入库）在同一个 100 万条消息的库上，对比改动前（主 checkout 的 `listMessages`）与改动后的结果和耗时。两组共 9 种查询，响应都用 `isDeepStrictEqual` 逐一比对，全部一致：

```txt
无统计信息（与线上一致）              改动前 → 改动后
默认首页 limit=25                       5,928 → 109 ms
offset=50000                            6,743 → 179 ms
limit=100 最后一页                     12,230 → 406 ms
host=discord                            1,264 →  25 ms
chat=<单个 Telegram 群>                   154 →   5 ms
as_of=900000                            5,620 → 104 ms
search=...（3 种）                     约 5,300 → 约 5,300 ms

有统计信息（ANALYZE 后）
默认首页                                2,980 →  50 ms
host=discord                              619 →  11 ms
search=...（3 种）                     约 2,700–3,100，基本不变
```

```bash
pnpm exec vitest run test/admin/message-audit.test.ts
# Test Files 1 passed (1), Tests 2 passed (2)；把 messages.ts 还原到改动前再跑，同样 2 passed
pnpm run lint
# exit 0
pnpm run check
# exit 0
git diff --check
# exit 0
pnpm test
# Test Files 629 passed (629), Tests 3482 passed | 2 skipped (3484)
```

未执行：线上真实数据库上的验证，线上耗时以部署后的实际 TTFB 为准。`search` 用的是 `LIKE '%…%'`，本质上要全表扫描，这次没有优化，百万级消息时仍需数秒；要提速得另做 FTS5。没有引入 `ANALYZE` / `PRAGMA optimize`：它会改变全库其他查询的执行计划，影响面超出本次范围。

## 提交

```txt
8e77bf84 Count and page the message listing on the filter tables alone
```
