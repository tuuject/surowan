import { and, eq, sql } from 'drizzle-orm';
import type { ConversationContextStore } from '../../context/store/index.ts';
import { listConversationContexts } from '../../context/store/queries.ts';
import type { ChatConfigEntry, ChatConfigRef } from '../../platform/config/index.ts';
import { resolveAgentSettings } from '../../platform/config/resolve.ts';
import { hostExecutionProfile } from '../../platform/host-profile.ts';
import { modelDisplayLabel } from '../../platform/models/label.ts';
import { type ExplicitTrigger, isWithinActiveWindows } from '../../platform/participation.ts';
import type { RuntimeConfigurationStore } from '../../platform/runtime-config.ts';
import { chatAttentionUntil, type ParticipationRegistry } from '../../store/participation.ts';
import { chats, dailyUsage } from '../../store/schema/index.ts';
import { readDailyTokenBudget } from '../../store/sleep.ts';
import { type BusinessStore, isChatPaused } from '../../store/store.ts';

export interface BotCommandStatusDeps {
  readonly store: BusinessStore;
  readonly configStore: RuntimeConfigurationStore;
  readonly contexts: ConversationContextStore;
  readonly participation: ParticipationRegistry;
  internalChatId(chat: ChatConfigRef): bigint | null;
  chatConfig(chat: ChatConfigRef): ChatConfigEntry | undefined;
}

export function chatStatus(deps: BotCommandStatusDeps, ref: ChatConfigRef, now: Date): string {
  const chat = deps.chatConfig(ref);
  if (chat === undefined) {
    throw new Error(`Chat ${ref.hostChatId} is not configured`);
  }
  const date = now.toISOString().slice(0, 10);
  const chatId = deps.internalChatId(ref);
  // The host's own ledger: its spend is accounted under the scope its profile names.
  const budgetScope = hostExecutionProfile(ref.hostKind).budgetScope;
  const tokens =
    deps.store.orm
      .select({ amount: dailyUsage.amount })
      .from(dailyUsage)
      .where(
        and(
          eq(dailyUsage.utcDate, date),
          eq(dailyUsage.scope, budgetScope),
          eq(dailyUsage.resource, (ref.hostChatId ?? 0n).toString()),
          eq(dailyUsage.metric, 'model_tokens'),
        ),
      )
      .get()?.amount ?? 0n;
  const dailyBudget = readDailyTokenBudget(
    deps.store.orm,
    deps.configStore.current().config.agent.daily_budget.max_tokens,
    { scope: budgetScope, now },
  );
  const dailyBudgetBasisPoints =
    (dailyBudget.usedTokens * 10_000n + dailyBudget.maxTokens / 2n) / dailyBudget.maxTokens;
  const dailyBudgetPercentage = `${dailyBudgetBasisPoints / 100n}.${(dailyBudgetBasisPoints % 100n).toString().padStart(2, '0')}%`;
  const tokenBreakdown =
    chatId === null
      ? null
      : deps.store.orm
          .all<{
            readTokens: bigint;
            writeTokens: bigint;
            cacheReadTokens: bigint;
            cacheWriteTokens: bigint;
          }>(
            sql`SELECT COALESCE(SUM(model_calls.input_tokens), 0) AS readTokens,
                      COALESCE(SUM(model_calls.output_tokens), 0) AS writeTokens,
                      COALESCE(SUM(model_calls.cache_read_tokens), 0) AS cacheReadTokens,
                      COALESCE(SUM(model_calls.cache_write_tokens), 0) AS cacheWriteTokens
               FROM model_calls
               JOIN invocations ON invocations.id = model_calls.invocation_id
               WHERE invocations.conversation_id IN (SELECT id FROM conversations WHERE chat_id = ${chatId})
                 AND substr(model_calls.finished_at, 1, 10) = ${date}`,
          )
          .at(0);
  const config = deps.configStore.current().config;
  const effective = resolveAgentSettings(config, chat);
  const paused = chatId !== null && isChatPaused(deps.store.orm, chatId);
  const hasProviderOverride = chat.provider !== undefined;
  const hasModelOverride = chat.model !== undefined;
  const hasThinkingOverride = chat.thinking_level !== undefined;
  const modelLabel =
    effective.provider === undefined || effective.model === undefined
      ? '未配置'
      : `${modelDisplayLabel(config, effective.provider, effective.model)}${hasProviderOverride || hasModelOverride ? '' : '（继承全局）'}`;
  const lines = [
    `本群模型: ${modelLabel}`,
    `思考强度: ${effective.thinking_level ?? '未配置'}${hasThinkingOverride ? '' : '（继承全局）'}`,
    `本群今日 token 用量: ${tokens.toLocaleString('en-US')}`,
    `全局今日 token 用量: ${dailyBudget.usedTokens.toLocaleString('en-US')} / ${dailyBudget.maxTokens.toLocaleString('en-US')} (${dailyBudgetPercentage})`,
    `读取: ${(tokenBreakdown?.readTokens ?? 0n).toLocaleString('en-US')}`,
    `写入: ${(tokenBreakdown?.writeTokens ?? 0n).toLocaleString('en-US')}`,
    `缓存读取: ${(tokenBreakdown?.cacheReadTokens ?? 0n).toLocaleString('en-US')}`,
    `缓存写入: ${(tokenBreakdown?.cacheWriteTokens ?? 0n).toLocaleString('en-US')}`,
  ];
  if (paused) {
    lines.push('互动: 已暂停');
    lines.push(...contextLines(deps, ref, chat));
    return lines.join('\n');
  }
  const participation = participationLine(deps, ref, chatId, now);
  if (participation !== null) {
    lines.push(participation);
  }
  lines.push(...contextLines(deps, ref, chat));
  return lines.join('\n');
}

/**
 * Conversation Context visibility in plain chat wording: how much retained
 * history the agent sees, how many of those rows are successful sends, and when
 * the last collection ran, shown in the chat's own clock.
 */
function contextLines(deps: BotCommandStatusDeps, ref: ChatConfigRef, chat: ChatConfigEntry): string[] {
  const rows =
    ref.hostChatId === null
      ? []
      : listConversationContexts(deps.store, { chat: { hostKind: ref.hostKind, hostChatId: ref.hostChatId } });
  if (rows.length === 0) {
    return ['上下文：尚未建立'];
  }
  const timezone = chat.timezone ?? deps.configStore.current().config.timezone;
  return rows.flatMap((row) => {
    const topic = row.messageThreadId === 0n ? '' : ` #${row.messageThreadId.toString()}`;
    const header = deps.contexts.header(row.conversationId);
    const stats = header === undefined ? null : deps.contexts.stats(header);
    const messages = stats?.messageCount ?? Number(row.messageCount);
    const sends = stats?.retainedSends ?? 0;
    const collected =
      stats?.lastGcAt == null ? '上次清理：尚未清理' : `上次清理：${localMinute(stats.lastGcAt, timezone)}`;
    return [`上下文${topic}：保留 ${messages} 条消息（其中回复 ${sends} 条）`, collected];
  });
}

/** A stored instant as the chat's wall clock, to the minute. */
function localMinute(iso: string, timezone: string): string {
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat('en-CA', {
      timeZone: timezone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      hourCycle: 'h23',
    })
      .formatToParts(new Date(iso))
      .map((part) => [part.type, part.value]),
  );
  return `${parts.year}-${parts.month}-${parts.day} ${parts.hour}:${parts.minute}`;
}

// Only chats with a configured schedule report a participation line, so chats
// that always participate keep the previous `/status` layout.
function participationLine(
  deps: BotCommandStatusDeps,
  ref: ChatConfigRef,
  chatId: bigint | null,
  now: Date,
): string | null {
  if (ref.hostChatId === null) {
    return null;
  }
  const chat = deps.store.orm
    .select({ type: chats.type })
    .from(chats)
    .where(and(eq(chats.hostKind, ref.hostKind), eq(chats.hostChatId, ref.hostChatId)))
    .get();
  if (chat === undefined) {
    return null;
  }
  const rule = deps.participation.ruleFor(deps.store.orm, ref, chat.type);
  if (rule === undefined) {
    return null;
  }
  if (rule.explicitTrigger !== null) {
    return explicitTriggerLine(rule.explicitTrigger);
  }
  // A keywords-only rule does not gate; reporting it as silent would be wrong.
  if (!rule.gated) {
    return null;
  }
  if (isWithinActiveWindows(rule, now)) {
    return '互动: 活跃时段内';
  }
  const until = chatId === null ? null : chatAttentionUntil(deps.store.orm, chatId, now);
  return until === null ? '互动: 静默（仅 @、Reply 或关键词触发）' : `互动: 注意力窗口至 ${until}`;
}

/** What the explicit-only mode accepts, worded by the trigger kind and never by the host. */
function explicitTriggerLine(trigger: ExplicitTrigger): string {
  switch (trigger) {
    case 'ask':
      return '参与模式：仅 /ask 唤起';
    case 'mention':
      return '参与模式：仅 @Bot 唤起';
  }
}
