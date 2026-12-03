import type { AgentTool } from '@earendil-works/pi-agent-core';
import { createMemberMessagesTool } from './member.ts';
import { createReadMessagesTool, createSearchTool } from './recall.ts';
import { groupMemoryEnabled, type GroupMemoryReadEnvironment } from './shared.ts';

/**
 * The first disclosure layer, the raw replay, and one member's own messages.
 *
 * `search_group_memory` returns one line per event with its message-id range;
 * `read_group_messages` replays a range from the same Chat; and
 * `search_member_messages` reads one member's stored messages directly, without
 * going through summaries. All three are Chat-scoped: an id, range or member
 * from another Chat reads as empty. Only the summary search depends on the
 * Chat's `group_memory.enabled`; raw messages are always stored.
 */
export function createGroupMemoryReadTools(env: GroupMemoryReadEnvironment): readonly AgentTool[] {
  if (groupMemoryEnabled(env)) {
    return groupMemoryReadToolDefinitions(env);
  }
  return [createReadMessagesTool(env), createMemberMessagesTool(env)];
}

/**
 * All three tools regardless of the Chat's switch. The registry preflight runs
 * on a preview context that belongs to no Chat, yet must bound the largest
 * registry any Chat can receive, so it always counts these definitions.
 */
export function groupMemoryReadToolDefinitions(env: GroupMemoryReadEnvironment): readonly AgentTool[] {
  return [createSearchTool(env), createReadMessagesTool(env), createMemberMessagesTool(env)];
}
