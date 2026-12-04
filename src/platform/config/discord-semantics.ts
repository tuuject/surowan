import { MAX_SQLITE_ROW_ID } from '../host-profile.ts';
import { validateChatAgentOverrides, validateParticipation, validateTimezone } from './checks.ts';
import type { FileConfig } from './index.ts';
import type { resolveDiscordSection } from './resolve.ts';

/**
 * Cross-field rules of the `discord` section: ID range, channel uniqueness and
 * the per-channel participation, timezone and model overrides. Split out of
 * `semantics.ts`, which keeps the global and Telegram rules, so neither file
 * drifts toward the repository's per-file size ceiling.
 */

/**
 * A Discord ID must fit the signed 64-bit integer the store keeps it in: the
 * schema pattern admits up to twenty digits, which can exceed it. The check is
 * on the decimal string, never through a number.
 */
function validateDiscordId(value: string, label: string): void {
  if (BigInt(value) > MAX_SQLITE_ROW_ID) {
    throw new Error(`Invalid ${label}: ${value} exceeds the 64-bit range the store can hold`);
  }
}

export function validateDiscordSection(config: FileConfig, discord: ReturnType<typeof resolveDiscordSection>): void {
  const chatIds = new Set<string>();
  for (const chat of discord.chats) {
    validateDiscordId(chat.id, 'Discord channel ID');
    if (chatIds.has(chat.id)) {
      throw new Error(`Duplicate Discord channel ID: ${chat.id}`);
    }
    chatIds.add(chat.id);
    if (chat.participation !== undefined) {
      validateParticipation(chat.participation, `chat ${chat.id} participation`);
    }
    if (chat.timezone !== undefined) {
      validateTimezone(chat.timezone, `chat ${chat.id} timezone`);
    }
    for (const ignoredUserId of chat.ignored_user_ids ?? []) {
      validateDiscordId(ignoredUserId, `ignored Discord user ID in chat ${chat.id}`);
    }
    validateChatAgentOverrides(config, chat);
  }
  for (const adminId of discord.admins ?? []) {
    validateDiscordId(adminId, 'Discord admin user ID');
  }
}
