import { resolveChatConfig } from '../../../platform/config/index.ts';
import type { CapabilityRefResolver, InvocationContext } from '../../../platform/invocation-context.ts';
import type { RuntimeConfigurationStore } from '../../../platform/runtime-config.ts';
import type { BusinessStore } from '../../../store/store.ts';
import { renderGroupTranscript, type GroupMemoryMessageRow, type GroupTranscriptOptions } from '../messages.ts';
import { GROUP_MEMORY_RECALL_IMAGE_REF_LIMIT, GROUP_MEMORY_READ_MAX_CHARACTERS } from '../index.ts';

/** What the group-memory primitives read; all fields are live invocation objects. */
export interface GroupMemoryReadEnvironment {
  readonly store: BusinessStore;
  readonly configStore: RuntimeConfigurationStore;
  readonly context: InvocationContext;
  /** Authorizes media rows this Chat's messages carry; bound to the running Context. */
  readonly capabilities: CapabilityRefResolver;
}

export function groupMemoryEnabled(env: GroupMemoryReadEnvironment): boolean {
  return (
    resolveChatConfig(env.configStore.current().config, env.store.orm, {
      hostKind: env.context.hostKind,
      hostChatId: env.context.hostChatId,
    })?.group_memory?.enabled === true
  );
}

/** The Chat-local clock and the configured ignore list, read fresh on every call. */
export function chatSettings(env: GroupMemoryReadEnvironment): {
  readonly timezone: string;
  /** The ids as the file writes them: numbers for Telegram, decimal strings for Discord. */
  readonly ignoredUserIds: readonly (number | string)[];
} {
  const config = env.configStore.current().config;
  const chat = resolveChatConfig(config, env.store.orm, {
    hostKind: env.context.hostKind,
    hostChatId: env.context.hostChatId,
  });
  return { timezone: chat?.timezone ?? config.timezone, ignoredUserIds: chat?.ignored_user_ids ?? [] };
}

export interface RecallImages {
  readonly refs: ReadonlyMap<bigint, string>;
  /** Pictures inside the window that the per-call cap left unauthorized. */
  readonly withheld: number;
}

/**
 * Authorizes the pictures of the messages about to be rendered. The window
 * follows `agent.context.ref_ttl_hours` and is judged by the message's send
 * time, so a picture that a summary can still reach is usable exactly as long
 * as an injected one. The cap bounds how many rows one call writes.
 */
export function authorizeRecallImages(
  rows: readonly GroupMemoryMessageRow[],
  env: GroupMemoryReadEnvironment,
  now: Date,
): RecallImages {
  const cutoff = now.getTime() - env.configStore.current().config.agent.context.ref_ttl_hours * 3_600_000;
  const refs = new Map<bigint, string>();
  let withheld = 0;
  for (const row of rows) {
    if (Date.parse(row.sentAt) < cutoff) {
      continue;
    }
    for (const media of row.media) {
      if (refs.has(media.id)) {
        continue;
      }
      if (refs.size >= GROUP_MEMORY_RECALL_IMAGE_REF_LIMIT) {
        withheld += 1;
        continue;
      }
      refs.set(media.id, env.capabilities.registerMediaRef(media.id));
    }
  }
  return { refs, withheld };
}

export function refsDetails(images: RecallImages): { refs?: Readonly<Record<string, readonly string[]>> } {
  return images.refs.size === 0 ? {} : { refs: { image_ref: [...images.refs.values()] } };
}

/** The rows that fit the result's character budget, measured before refs are minted. */
export function fitCharacterBudget(
  rows: readonly GroupMemoryMessageRow[],
  options: GroupTranscriptOptions,
): GroupMemoryMessageRow[] {
  const included: GroupMemoryMessageRow[] = [];
  let characters = 0;
  for (const row of rows) {
    const rendered = renderGroupTranscript([row], options);
    if (included.length > 0 && characters + rendered.length + 1 > GROUP_MEMORY_READ_MAX_CHARACTERS) {
      break;
    }
    included.push(row);
    characters += rendered.length + 1;
  }
  return included;
}

export function imageHint(images: RecallImages, narrow: string): readonly string[] {
  return images.withheld === 0
    ? []
    : [
        `[${images.withheld} more pictures were sent within the reference window but not authorized; at most ${GROUP_MEMORY_RECALL_IMAGE_REF_LIMIT} img_ refs are issued per call, so ${narrow}]`,
      ];
}
