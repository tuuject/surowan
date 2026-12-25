/**
 * The policy an invocation runs under, resolved once and then fixed.
 *
 * Core code used to reach into `config.telegram` directly: the context builder
 * and the agent runtime resolved the chat entry by Telegram chat id, and the
 * scheduler read the debounce window from the live config while finalising a
 * run. That only works for one host, because a Playground room has no Telegram
 * chat id and no `telegram.chats` entry to resolve.
 *
 * A policy names the host explicitly and carries the pieces an invocation
 * needs (agent settings, timezone, debounce window, gate key). Resolving it is
 * the only place that decides how a host maps to those pieces, so callers do
 * not have to know whether they are looking at a Telegram chat or a room. The
 * debounce window itself is resolved in `config/resolve.ts`, because config
 * validation checks it per host before any policy exists.
 */

import type { Orm } from '../store/store.ts';
import { type ChatLanguage, resolveChatLanguage } from './chat-language.ts';
import type { RawConfig } from './config/index.ts';
import { resolveChatConfig } from './config/index.ts';
import { resolveAgentSettings } from './config/resolve.ts';
import { hostExecutionProfile, policyScopeChatId } from './host-profile.ts';
import type { HostKind } from './im-host/identity.ts';

/** The resolved agent settings for one scope. */
export type InvocationAgentSettings = ReturnType<typeof resolveAgentSettings>;

/** The chat a policy belongs to, as core sees it. */
export interface InvocationScope {
  readonly hostKind: HostKind;
  /** Internal `chats.id`: the row's own identity, never a host-native id. */
  readonly chatId: bigint;
  /**
   * The host's own chat id (`chats.host_chat_id`): the Telegram chat id for
   * Telegram, `null` for a host that addresses its chats internally.
   */
  readonly hostChatId: bigint | null;
  readonly chatType: string;
}

export interface InvocationPolicy {
  readonly hostKind: HostKind;
  /** Internal `chats.id`. */
  readonly chatId: bigint;
  readonly hostChatId: bigint | null;
  readonly chatType: string;
  readonly agent: InvocationAgentSettings;
  readonly timezone: string;
  /** Instructions the chat entry contributes, empty when it has none. */
  readonly instructions: string;
  /** The Chat's language for replies, documentation and product knowledge. */
  readonly language: ChatLanguage;
  /** The model gate key: host first, so equal ids never share a gate. */
  readonly gateKey: string;
}

/**
 * The model gate key for a scope.
 *
 * Telegram chat ids and internal chat ids are drawn from different sequences,
 * so an unqualified id can make a room and a Telegram chat share a gate. The
 * host prefix keeps them apart while leaving every Telegram run on one key.
 */
export function invocationGateKey(hostKind: HostKind, chatId: bigint): string {
  return `${hostKind}:${chatId}`;
}

/**
 * Resolve the policy for a scope.
 *
 * Telegram keeps its original behaviour: the chat entry decides the agent and
 * timezone, and the missing-entry error stays exactly as it was. A room has no
 * chat entry, so it uses the configured agent defaults, the global timezone,
 * and no debounce window.
 */
export function resolveInvocationPolicy(config: RawConfig, orm: Orm, scope: InvocationScope): InvocationPolicy {
  const chat = resolveChatConfig(config, orm, scope);
  if (hostExecutionProfile(scope.hostKind).chatSource === 'config' && chat === undefined) {
    throw new Error(`Invocation chat ${scope.hostChatId} is no longer configured`);
  }
  return {
    hostKind: scope.hostKind,
    chatId: scope.chatId,
    hostChatId: scope.hostChatId,
    chatType: scope.chatType,
    agent: resolveAgentSettings(config, chat),
    timezone: chat?.timezone ?? config.timezone,
    instructions: chat?.instructions ?? '',
    language: resolveChatLanguage(chat?.language),
    gateKey: invocationGateKey(
      scope.hostKind,
      policyScopeChatId(scope.hostKind, { hostChatId: scope.hostChatId, chatId: scope.chatId }),
    ),
  };
}
