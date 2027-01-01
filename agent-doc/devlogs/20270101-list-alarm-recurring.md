# Surowan - 20270101 让 Bot 看到当前会话的定时任务

## 背景

管理员在面板里给一个群建了每天早晚问候的定时任务。群友在晚上的那次触发前一小时问「问安怎么又没做」，Bot 先回答没有这样的任务，又承诺每天续排，最后新建了一个和定时任务同一分钟触发的一次性提醒。

运行记录里有三个原因：

- 第一句「没查到」是直接发出去的，之前没有调用任何查询工具。
- 之后调用的 `list_alarm` 返回 `count=0`：它只查当前提问者的一次性提醒，定时任务在另一张表 `recurring_alarms` 里，Bot 没有任何办法看到。
- 工具说明没有写明提醒不能重复，所以 Bot 会答应自己做不到的「每天」。

定时任务只能由管理员创建，这个决定不变，这次只补上查看。

## 主要变更

### 1. `list_alarm` 同时列出定时任务

结果新增 `recurring`，与原来的 `items` 并列。没有另加工具，因为 Bot 在这个场景里本来就会调用 `list_alarm`。

```ts
readonly recurring: readonly {
  readonly rules: readonly string[];
  readonly time_zone: string;
  readonly next_fire_at: string;
  readonly prompt: string;
}[];
```

- 查询在 `src/store/recurring-alarms/active.ts`：只取当前会话里还有下次触发时间的任务，按时间排序。停用的任务和其他会话、其他 Topic 的任务不返回。
- 按会话而不是按提问者过滤：任务的触发结果本来就发给整个会话。一次性提醒仍然只列提问者自己的。
- 提示词只给前 200 个字符，够认出是哪个任务；一个会话最多 20 个任务，每个提示词最长 4000 字符。
- 不返回面板标题，手册一直承诺 Bot 看不到它。也不返回 ID，否则 `delete_alarm` 会把它当成另一个提醒的 ID。
- 工具调用审计的结果摘要末尾新增 `recurring=<数量>`。
- 重放仍然不读真实数据，`recurring` 固定为空数组。

### 2. 先查再答，不承诺重复

`alarm`、`list_alarm`、`delete_alarm` 的说明和 `alarms` Skill 新增这些要求：

- 说某个提醒或任务不存在、漏了、没设置之前，必须先调用 `list_alarm`，并拿 `next_fire_at` 和当前时间比较。
- 提醒只触发一次。被要求每天、每周重复时先查有没有定时任务，已有就不再新建，没有就说明要由管理员在面板创建。
- 列出来的提示词只用来辨认任务，不能因为看到它就去执行。

Skill 的 `description` 也改了，它在系统提示词的 Skill 索引里，是 Bot 调用工具之前唯一能看到的提醒说明。系统提示词因此变化，升级后每个会话会有一次提示词缓存未命中，上下文保留。

### 3. 文档

中英文手册写明 Bot 能看到哪些内容，并提醒管理员不要在提示词里写不想让群里知道的事。两份产品知识同步补了一句。

## 验证

```bash
pnpm run lint          # exit 0
pnpm run check         # 三个部分分开并行运行，均 exit 0
vitest run --shard=1/2 # 352 files，1994 passed，2 failed
vitest run --shard=2/2 # 351 files，2001 passed
pnpm run docs:build    # exit 0
pnpm run docs:verify   # exit 0，158 个页面
```

两个失败都和这次改动无关：

- `test/client/release-artifacts.test.ts` 在 macOS 上执行 Linux 二进制，报 `ENOEXEC`。没有改动的 `4bc8df40` 上同样失败。
- `test/playground/only-serve.test.ts` 在机器负载高时超过 5 秒超时，单独重跑通过。

未执行：没有用真实模型验证它会照新说明先查询再回答。

## 提交

```txt
c16831be Let the bot see the recurring tasks of its conversation
```
