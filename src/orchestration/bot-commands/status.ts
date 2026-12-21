import { and, eq, sql } from 'drizzle-orm';
import type { ConversationContextStore } from '../../context/store/index.ts';
import { countConversationContexts, listConversationContexts } from '../../context/store/queries.ts';
import { type ChatLanguage, resolveChatLanguage } from '../../platform/chat-language.ts';
import type { ChatConfigEntry, ChatConfigRef } from '../../platform/config/index.ts';
import { resolveAgentSettings } from '../../platform/config/resolve.ts';
import { hostExecutionProfile } from '../../platform/host-profile.ts';
import { type ExplicitTrigger, isWithinActiveWindows } from '../../platform/participation.ts';
import type { RuntimeConfigurationStore } from '../../platform/runtime-config.ts';
import { chatAttentionUntil, type ParticipationRegistry } from '../../store/participation.ts';
import { chats, dailyUsage } from '../../store/schema/index.ts';
import { readDailyTokenBudget } from '../../store/sleep.ts';
import { type BusinessStore, isChatPaused } from '../../store/store.ts';
import { commandMessages } from './messages/index.ts';
import type { BotCommandMessages } from './messages/index.ts';
import {
  boundedModelLabel,
  commandReplyLimit,
  fitReplyText,
  formatContextCount,
  formatCount,
  formatPercent,
} from './format.ts';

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
  const language = resolveChatLanguage(chat.language);
  const messages = commandMessages(language);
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
  const dailyBudgetPercentage = formatPercent(language, dailyBudgetBasisPoints);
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
      ? messages.notConfigured
      : boundedModelLabel(
          config,
          effective.provider,
          effective.model,
          hasProviderOverride || hasModelOverride ? '' : messages.inheritedGlobalSuffix,
        );
  const lines = [
    messages.menuModelLine(modelLabel),
    messages.menuEffortLine(effective.thinking_level ?? messages.notConfigured, !hasThinkingOverride),
    messages.statusChatTokens(formatCount(language, tokens)),
    messages.statusGlobalTokens(
      formatCount(language, dailyBudget.usedTokens),
      formatCount(language, dailyBudget.maxTokens),
      dailyBudgetPercentage,
    ),
    messages.statusRead(formatCount(language, tokenBreakdown?.readTokens ?? 0n)),
    messages.statusWrite(formatCount(language, tokenBreakdown?.writeTokens ?? 0n)),
    messages.statusCacheRead(formatCount(language, tokenBreakdown?.cacheReadTokens ?? 0n)),
    messages.statusCacheWrite(formatCount(language, tokenBreakdown?.cacheWriteTokens ?? 0n)),
  ];
  const maxCharacters = commandReplyLimit(ref.hostKind);
  const contexts = contextBlocks(deps, ref, chat, language);
  if (paused) {
    lines.push(messages.statusPaused);
    return renderStatus(lines, contexts, messages, maxCharacters);
  }
  const participation = participationLine(deps, ref, chatId, now, language);
  if (participation !== null) {
    lines.push(participation);
  }
  return renderStatus(lines, contexts, messages, maxCharacters);
}

interface ContextBlocks {
  readonly blocks: readonly (readonly string[])[];
  readonly total: number;
}

/** Joins the report, dropping trailing topic blocks that would exceed the host's text limit. */
function renderStatus(
  baseLines: readonly string[],
  contexts: ContextBlocks,
  messages: BotCommandMessages,
  maxCharacters: number,
): string {
  const { blocks, total } = contexts;
  const render = (kept: number): string => {
    const lines = [...baseLines, ...blocks.slice(0, kept).flat()];
    const omitted = total - kept;
    if (omitted > 0) {
      lines.push(messages.contextsOmitted(omitted));
    }
    return lines.join('\n');
  };
  const full = render(blocks.length);
  if (full.length <= maxCharacters) {
    return full;
  }
  for (let kept = blocks.length - 1; kept >= 0; kept -= 1) {
    const candidate = render(kept);
    if (candidate.length <= maxCharacters) {
      return candidate;
    }
  }
  return fitReplyText(render(0), maxCharacters);
}

/**
 * Conversation Context visibility in plain chat wording: how much retained
 * history the agent sees, how many of those rows are successful sends, and when
 * the last collection ran, shown in the chat's own clock.
 */
function contextBlocks(
  deps: BotCommandStatusDeps,
  ref: ChatConfigRef,
  chat: ChatConfigEntry,
  language: ChatLanguage,
): ContextBlocks {
  const messages = commandMessages(language);
  const filter = ref.hostChatId === null ? undefined : { chat: { hostKind: ref.hostKind, hostChatId: ref.hostChatId } };
  const rows = filter === undefined ? [] : listConversationContexts(deps.store, filter);
  if (rows.length === 0) {
    return { blocks: [[messages.contextNotEstablished]], total: 0 };
  }
  const total = countConversationContexts(deps.store, filter);
  const timezone = chat.timezone ?? deps.configStore.current().config.timezone;
  const blocks = rows.map((row) => {
    const topicId = row.messageThreadId === 0n ? null : row.messageThreadId.toString();
    const header = deps.contexts.header(row.conversationId);
    const stats = header === undefined ? null : deps.contexts.stats(header);
    const messagesCount = formatContextCount(language, stats?.messageCount ?? Number(row.messageCount));
    const sends = formatContextCount(language, stats?.retainedSends ?? 0);
    const lastGcAt = stats?.lastGcAt ?? null;
    const collected =
      lastGcAt === null ? messages.lastCleanupNotYet : messages.lastCleanupAt(localMinute(lastGcAt, timezone));
    return [messages.contextLine(topicId, messagesCount, sends), collected];
  });
  return { blocks, total };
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
  language: ChatLanguage,
): string | null {
  if (ref.hostChatId === null) {
    return null;
  }
  const messages = commandMessages(language);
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
    return explicitTriggerLine(rule.explicitTrigger, messages);
  }
  // A keywords-only rule does not gate; reporting it as silent would be wrong.
  if (!rule.gated) {
    return null;
  }
  if (isWithinActiveWindows(rule, now)) {
    return messages.participationActive;
  }
  const until = chatId === null ? null : chatAttentionUntil(deps.store.orm, chatId, now);
  return until === null
    ? messages.participationSilent(hostExecutionProfile(ref.hostKind).askCommand)
    : messages.participationAttentionUntil(until);
}

/** What the explicit-only mode accepts, worded by the trigger kind and never by the host. */
function explicitTriggerLine(trigger: ExplicitTrigger, messages: ReturnType<typeof commandMessages>): string {
  switch (trigger) {
    case 'ask':
      return messages.participationAskOnly;
    case 'mention':
      return messages.participationMentionOnly;
  }
}
