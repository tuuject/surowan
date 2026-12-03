import { ToolError } from '../../platform/tool-error.ts';
import type { AgentTool } from '@earendil-works/pi-agent-core';
import type { ImageContent } from '@earendil-works/pi-ai';
import type { AgentAssetSummary, AgentPromptAsset, PublicModel } from '@surowan/image-service';
import { createExecuteTool } from '../../capabilities/execute-tool.ts';
import type { EmptyTextSendStrategy } from '../../capabilities/send/support.ts';
import { isMemoActive, searchMemoEntries } from '../../context/memo-pad/search.ts';
import { SystemResourceError, type SystemResources } from '../../platform/system-resources.ts';
import type { ToolAudit } from '../../store/tool-audit.ts';
import {
  checkedInput,
  replayBlockedTool,
  replayCapability,
  replayExecuteTool,
  replayZzzTool,
  replayEndInvocationTool,
} from './tools-capabilities.ts';
import { replaySendReplyTool, replaySendTool } from './tools-send.ts';
import {
  ReadMemoryInputValidator,
  ReplayReadInputValidator,
  SearchMemoryInputValidator,
  replayToolBase,
} from './tools-spec.ts';

/**
 * Scene execution against current tool definitions, never their production
 * executors. Each call is either synthesized in memory
 * (`synthetic`), served from readonly system resources or scene-authorized
 * image bytes (`live_read`), or refused (`blocked`). Production executors for
 * web fetching, sticker search, Vision, unknown capabilities, unknown
 * top-level tools, and MCP tools are all deny-by-default. The image model
 * directory and both asset searches page credential-free snapshots taken at
 * the start of the run. Only a bounded preview of each prompt reaches the model.
 */

export type ReplayDispatchMode = 'synthetic' | 'live_read' | 'blocked';

export type ReplayToolDefinition = Pick<AgentTool, 'name' | 'label' | 'description' | 'parameters'>;
export interface ReplayToolRegistry {
  readonly tools: readonly ReplayToolDefinition[];
  readonly capabilities: readonly ReplayToolDefinition[];
}

export function toolDefinition(tool: ReplayToolDefinition): ReplayToolDefinition {
  return { name: tool.name, label: tool.label, description: tool.description, parameters: tool.parameters };
}

export interface ReplayToolOptions {
  readonly readImage?: (ref: string, signal: AbortSignal) => Promise<ImageContent>;
  /** The current image model directory, credential-free; absent means an empty catalog. */
  readonly imageModels?: readonly PublicModel[];
  /** The current agent-visible asset library (text projection); absent means empty. */
  readonly imageAssets?: readonly AgentAssetSummary[];
  /** Shared prompt templates at replay start, including their text for matching. */
  readonly promptAssets?: readonly AgentPromptAsset[];
  readonly maxTextLength?: number;
  readonly disallowBlankLines?: boolean;
  readonly allowReplyMessageMultipleTimes?: boolean;
  /** Mirrors the production duplicate send guard within one replay scene. */
  readonly duplicateSendGuard?: { readonly onRejected: () => void };
  /** Mirrors the production empty-text strategy for a text message sent without text. */
  readonly emptyTextStrategy?: EmptyTextSendStrategy;
  /** Mirrors the production fallback texts under `random_text`. */
  readonly emptyTextFallback?: readonly string[];
  /** Mirrors the production outcome hook, for the consecutive-silent breaker. */
  readonly onSendOutcome?: (outcome: 'published' | 'silent') => void;
  readonly replyMessageIds?: ReadonlySet<string>;
}

/** One successfully synthesized `send`; `arguments` are the call's own input fields. */
export interface ReplayOutput {
  readonly tool_call_id: string;
  readonly tool_name: 'send';
  readonly arguments: Record<string, unknown>;
  readonly reply_to_message_id: string | null;
}

/**
 * One attempted tool dispatch. `mode` is the path the call took, not its
 * outcome: `blocked` calls are recorded before the refusal is thrown, a
 * `live_read` is recorded before the resource read is attempted, and a
 * `synthetic` call is recorded when its tool handles it without any external
 * effect. `capability` is set for `execute.call` dispatches and names the inner
 * capability the call targeted.
 * Saving an image records its readonly source load, then synthetic persistence
 * only after success; reading that replay-local URI is entirely synthetic.
 */
export interface ReplayDispatch {
  readonly tool_call_id: string;
  readonly tool_name: string;
  readonly mode: ReplayDispatchMode;
  readonly capability?: string;
}

export interface ReplayTools {
  readonly tools: AgentTool[];
  readonly outputs: ReplayOutput[];
  readonly dispatches: ReplayDispatch[];
}

interface MemoryEntry {
  readonly id: string;
  readonly summary: string;
  readonly detail: string;
  readonly createdAt: string;
  readonly updatedAt: string;
  readonly expiresAt: string | null;
}

interface AlarmEntry {
  readonly scheduledAt: string;
  readonly summary: string;
}

export interface ReplayState {
  readonly outputs: ReplayOutput[];
  readonly dispatches: ReplayDispatch[];
  readonly memories: Map<string, MemoryEntry>;
  /** Memo ids whose detail a scene tool has read. */
  readonly memoryReads: Set<string>;
  readonly alarms: Map<string, AlarmEntry>;
  readonly imageResults: Map<string, ImageContent>;
  /** Saved bytes live only in this replay; these URIs never access production blobs. */
  readonly savedImages: Map<string, ImageContent>;
  /** Content the reply policy rejected in this scene; retargeting it is refused. */
  readonly burnedContentKeys: Set<string>;
  sends: number;
  nextAlarmId: bigint;
  readonly options: ReplayToolOptions;
}

export function createReplayTools(
  input: ReplayToolRegistry,
  resources: SystemResources,
  options: ReplayToolOptions = {},
): ReplayTools {
  const state: ReplayState = {
    outputs: [],
    dispatches: [],
    memories: new Map(),
    memoryReads: new Set(),
    alarms: new Map(),
    imageResults: new Map(),
    savedImages: new Map(),
    burnedContentKeys: new Set(),
    sends: 0,
    nextAlarmId: 0n,
    options,
  };
  // The runner captures audit events from the tool results; replay only needs a
  // no-op sink so the same createExecuteTool dispatch path can run.
  const audit: ToolAudit = {
    start: () => ({ succeed: () => {}, fail: () => {} }),
    reject: () => {},
  };
  const execute = createExecuteTool({
    audit,
    capabilities: input.capabilities.map((definition) => replayCapability(definition, state)),
  });
  const registeredCapabilities = new Set(input.capabilities.map((definition) => definition.name));
  const tools: AgentTool[] = [];
  const seen = new Set<string>();
  for (const definition of input.tools) {
    if (seen.has(definition.name)) {
      throw new Error(`Duplicate replay tool definition: ${definition.name}`);
    }
    seen.add(definition.name);
    tools.push(replayTool(definition, state, resources, execute, registeredCapabilities));
  }
  return { tools, outputs: state.outputs, dispatches: state.dispatches };
}

function replayTool(
  definition: ReplayToolDefinition,
  state: ReplayState,
  resources: SystemResources,
  execute: AgentTool,
  registeredCapabilities: ReadonlySet<string>,
): AgentTool {
  if (definition.name === 'read') {
    return replayReadTool(definition, resources, state.dispatches);
  }
  if (definition.name === 'send') {
    return replaySendTool(definition, state);
  }
  if (definition.name === 'send_reply') {
    return replaySendReplyTool(definition, state);
  }
  if (definition.name === 'execute') {
    return replayExecuteTool(definition, execute, state, registeredCapabilities);
  }
  if (definition.name === 'zzz') {
    return replayZzzTool(definition, state.dispatches);
  }
  if (definition.name === 'end_invocation') {
    return replayEndInvocationTool(definition, state.dispatches);
  }
  if (definition.name === 'search_memory') {
    return replaySearchMemoryTool(definition, state);
  }
  if (definition.name === 'read_memory') {
    return replayReadMemoryTool(definition, state);
  }
  return replayBlockedTool(definition, state.dispatches);
}

function replayReadTool(
  definition: ReplayToolDefinition,
  resources: SystemResources,
  dispatches: ReplayDispatch[],
): AgentTool {
  return {
    ...replayToolBase(definition),
    execute: async (toolCallId, params, signal) => {
      signal?.throwIfAborted();
      const input = checkedInput(ReplayReadInputValidator, params, 'read');
      dispatches.push({ tool_call_id: toolCallId, tool_name: 'read', mode: 'live_read' });
      try {
        const resource = await resources.readText(input.uri, input.base);
        return {
          content: [{ type: 'text' as const, text: resource.text }],
          details: { uri: resource.uri, truncated: resource.truncated },
        };
      } catch (error) {
        throw new ToolError(
          error instanceof SystemResourceError
            ? `read failed: ${error.code} (${error.message})`
            : 'read failed: read_error',
        );
      }
    },
  };
}

function replaySearchMemoryTool(definition: ReplayToolDefinition, state: ReplayState): AgentTool {
  return {
    ...replayToolBase(definition),
    execute: async (toolCallId, params, signal) => {
      signal?.throwIfAborted();
      const input = checkedInput(SearchMemoryInputValidator, params, 'search_memory');
      state.dispatches.push({ tool_call_id: toolCallId, tool_name: 'search_memory', mode: 'synthetic' });
      const matches = searchMemoEntries([...state.memories.values()], input);
      return {
        content: [
          {
            type: 'text' as const,
            text:
              matches.length === 0
                ? 'No matching memories in this Chat.'
                : [
                    `Found ${matches.length} memories:`,
                    ...matches.map(
                      (entry) =>
                        `- ${entry.id} [${entry.expiresAt === null ? 'long-term' : `short-term, expires ${entry.expiresAt}`}; created ${entry.createdAt}]: ${entry.summary}`,
                    ),
                    'Call read_memory with an id to read its detail.',
                  ].join('\n'),
          },
        ],
        details: { count: matches.length },
      };
    },
  };
}

function replayReadMemoryTool(definition: ReplayToolDefinition, state: ReplayState): AgentTool {
  return {
    ...replayToolBase(definition),
    execute: async (toolCallId, params, signal) => {
      signal?.throwIfAborted();
      const input = checkedInput(ReadMemoryInputValidator, params, 'read_memory');
      state.dispatches.push({ tool_call_id: toolCallId, tool_name: 'read_memory', mode: 'synthetic' });
      const entry = state.memories.get(input.id);
      if (entry === undefined || !isMemoActive(entry)) {
        throw new ToolError('Memory not found in this Chat');
      }
      state.memoryReads.add(input.id);
      return {
        content: [
          {
            type: 'text' as const,
            text: [
              `id: ${input.id}`,
              `summary: ${entry.summary}`,
              `created_at: ${entry.createdAt}`,
              `expires_at: ${entry.expiresAt ?? 'permanent'}`,
              'detail:',
              entry.detail,
            ].join('\n'),
          },
        ],
        details: { id: input.id },
      };
    },
  };
}
