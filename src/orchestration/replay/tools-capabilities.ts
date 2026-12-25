/**
 * The replay capabilities and remaining replay tools: execute dispatch
 * bookkeeping, zzz, end_invocation, the blocked tool, the in-memory memory
 * surface, and the plugins' simulations.
 */

import type { AgentTool } from '@earendil-works/pi-agent-core';
import Compile from 'typebox/compile';
import { END_INVOCATION_RESULT } from '../../capabilities/end-invocation-tool.ts';
import { capability, type ExecutableCapability } from '../../capabilities/execute-tool.ts';
import { MEMO_WRITE_INPUT_MAX_BYTES, newMemoBlobId, newMemoId } from '../../context/memo-pad/index.ts';
import { isMemoActive } from '../../context/memo-pad/search.ts';
import { ToolError } from '../../platform/tool-error.ts';
import type { SimulatedTool } from '../../plugins/replay.ts';
import type { ReplayDispatch, ReplayState, ReplayToolDefinition } from './tools.ts';
import {
  AddMemoInputValidator,
  DeleteMemoInputValidator,
  EndInvocationInputValidator,
  REPLAY_MINIMUM_SLEEP_MS,
  replayToolBase,
  SaveMemoImageInputValidator,
  SYNTHETIC_CAPABILITIES,
  UpdateMemoInputValidator,
  ZzzInputValidator,
} from './tools-spec.ts';

export function replayZzzTool(definition: ReplayToolDefinition, dispatches: ReplayDispatch[]): AgentTool {
  return {
    ...replayToolBase(definition),
    execute: async (toolCallId, params, signal) => {
      signal?.throwIfAborted();
      if (!ZzzInputValidator.Check(params)) {
        throw new ToolError('zzz input does not match the tool schema');
      }
      dispatches.push({ tool_call_id: toolCallId, tool_name: 'zzz', mode: 'synthetic' });
      const now = new Date();
      const nextResetAt = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() + 1);
      const sleepUntil = new Date(Math.max(now.getTime() + REPLAY_MINIMUM_SLEEP_MS, nextResetAt)).toISOString();
      return {
        content: [{ type: 'text' as const, text: `Sleeping until ${sleepUntil}` }],
        details: { sleep_until: sleepUntil, entered: true },
      };
    },
  };
}

/**
 * Records the call and answers like production; the replay loop ends the run
 * after the turn, as `finishTurn` does for a live invocation.
 */
export function replayEndInvocationTool(definition: ReplayToolDefinition, dispatches: ReplayDispatch[]): AgentTool {
  return {
    ...replayToolBase(definition),
    execute: async (toolCallId, params, signal) => {
      signal?.throwIfAborted();
      if (!EndInvocationInputValidator.Check(params)) {
        throw new ToolError('end_invocation input does not match the tool schema');
      }
      dispatches.push({ tool_call_id: toolCallId, tool_name: 'end_invocation', mode: 'synthetic' });
      return { content: [{ type: 'text' as const, text: END_INVOCATION_RESULT }], details: {} };
    },
  };
}

export function replayExecuteTool(
  definition: ReplayToolDefinition,
  inner: AgentTool,
  state: ReplayState,
  registeredCapabilities: ReadonlySet<string>,
): AgentTool {
  return {
    ...replayToolBase(definition),
    execute: async (toolCallId, params, signal) => {
      signal?.throwIfAborted();
      recordExecuteDispatch(state, toolCallId, params, registeredCapabilities);
      const imageCallId = `${toolCallId}:read_image`;
      try {
        // The shared execute gateway validates and audits text envelopes. Scene
        // reads additionally return bytes to this image-capable model, not Vision.
        const result = await inner.execute(toolCallId, params, signal);
        const request = params as { action?: unknown; tool?: unknown };
        if (request.action === 'call' && request.tool === 'save_memo_image') {
          state.dispatches.push({
            tool_call_id: toolCallId,
            tool_name: 'execute',
            mode: 'synthetic',
            capability: 'save_memo_image',
          });
        }
        const image = state.imageResults.get(imageCallId);
        return image === undefined ? result : { ...result, content: [...result.content, image] };
      } finally {
        state.imageResults.delete(imageCallId);
      }
    },
  };
}

export function replayBlockedTool(definition: ReplayToolDefinition, dispatches: ReplayDispatch[]): AgentTool {
  return {
    ...replayToolBase(definition),
    execute: async (toolCallId, _params, signal) => {
      signal?.throwIfAborted();
      dispatches.push({ tool_call_id: toolCallId, tool_name: definition.name, mode: 'blocked' });
      throw new ToolError(`scene test blocks tool ${definition.name}: no production executor is wired`);
    },
  };
}

export function replayCapability(definition: ReplayToolDefinition, state: ReplayState): ExecutableCapability {
  if (definition.name === 'typing') {
    return capability(
      {
        ...replayToolBase(definition),
        execute: async (_id, _params, signal) => {
          signal?.throwIfAborted();
          return { content: [{ type: 'text', text: 'Typing requested; use send to publish the reply.' }], details: {} };
        },
      },
      false,
    );
  }
  const readImage = state.options.readImage;
  if (definition.name === 'read_image' && readImage !== undefined) {
    return capability(
      {
        ...replayToolBase(definition),
        execute: async (id, params, signal) => {
          const input = params as { image_ref?: unknown };
          if (typeof input.image_ref !== 'string') {
            throw new ToolError('read_image input does not match the tool schema');
          }
          signal?.throwIfAborted();
          const image =
            state.savedImages.get(input.image_ref) ??
            (await readImage(input.image_ref, signal ?? new AbortController().signal));
          signal?.throwIfAborted();
          state.imageResults.set(id, image);
          return { content: [{ type: 'text', text: 'Scene image loaded.' }], details: { scene_image: true } };
        },
      },
      false,
    );
  }
  if (definition.name === 'add_memo') {
    return capability(replayAddMemoTool(definition, state), true, { inputMaxBytes: MEMO_WRITE_INPUT_MAX_BYTES });
  }
  if (definition.name === 'update_memo') {
    return capability(replayUpdateMemoTool(definition, state), true, { inputMaxBytes: MEMO_WRITE_INPUT_MAX_BYTES });
  }
  if (definition.name === 'delete_memo') {
    return capability(replayDeleteMemoTool(definition, state), true);
  }
  if (definition.name === 'save_memo_image' && readImage !== undefined) {
    return capability(replaySaveMemoImageTool(definition, state, readImage), true);
  }
  const simulation = state.options.simulations?.get(definition.name);
  if (simulation !== undefined) {
    return simulatedCapability(definition, simulation);
  }
  return replayBlockedCapability(definition);
}

function replayAddMemoTool(definition: ReplayToolDefinition, state: ReplayState): AgentTool {
  return {
    ...replayToolBase(definition),
    execute: async (_toolCallId, params, signal) => {
      signal?.throwIfAborted();
      const input = checkedInput(AddMemoInputValidator, params, 'add_memo');
      const now = new Date();
      const timestamp = now.toISOString();
      const expiresAt =
        input.ttl_seconds === undefined ? null : new Date(now.getTime() + input.ttl_seconds * 1_000).toISOString();
      const id = newMemoId();
      state.memories.set(id, {
        id,
        summary: input.summary,
        detail: input.detail,
        createdAt: timestamp,
        updatedAt: timestamp,
        expiresAt,
      });
      return {
        content: [
          {
            type: 'text' as const,
            text: `Saved ${id}; ${expiresAt === null ? 'it does not expire' : `it expires at ${expiresAt}`}`,
          },
        ],
        details: { id, expires_at: expiresAt },
      };
    },
  };
}

function replayUpdateMemoTool(definition: ReplayToolDefinition, state: ReplayState): AgentTool {
  return {
    ...replayToolBase(definition),
    execute: async (_toolCallId, params, signal) => {
      signal?.throwIfAborted();
      const input = checkedInput(UpdateMemoInputValidator, params, 'update_memo');
      const existing = state.memories.get(input.id);
      const now = new Date();
      if (existing === undefined || !isMemoActive(existing, now)) {
        throw new ToolError('Memory not found in this Chat');
      }
      if (!state.memoryReads.has(input.id)) {
        throw new ToolError('Read this memory with read_memory before modifying it');
      }
      const expiresAt =
        input.ttl_seconds === undefined
          ? existing.expiresAt
          : input.ttl_seconds === null
            ? null
            : new Date(now.getTime() + input.ttl_seconds * 1_000).toISOString();
      state.memories.set(input.id, {
        id: input.id,
        summary: input.summary ?? existing.summary,
        detail: input.detail ?? existing.detail,
        createdAt: existing.createdAt,
        updatedAt: now.toISOString(),
        expiresAt,
      });
      state.memoryReads.delete(input.id);
      return {
        content: [
          {
            type: 'text' as const,
            text: `Updated ${input.id}; ${expiresAt === null ? 'it does not expire' : `it expires at ${expiresAt}`}`,
          },
        ],
        details: { id: input.id, expires_at: expiresAt },
      };
    },
  };
}

function replayDeleteMemoTool(definition: ReplayToolDefinition, state: ReplayState): AgentTool {
  return {
    ...replayToolBase(definition),
    execute: async (_toolCallId, params, signal) => {
      signal?.throwIfAborted();
      const input = checkedInput(DeleteMemoInputValidator, params, 'delete_memo');
      const deleted = state.memories.delete(input.id);
      state.memoryReads.delete(input.id);
      return {
        content: [
          {
            type: 'text' as const,
            text: deleted ? `Memory ${input.id} deleted` : `Memory ${input.id} was already gone`,
          },
        ],
        details: { id: input.id, deleted },
      };
    },
  };
}

function replaySaveMemoImageTool(
  definition: ReplayToolDefinition,
  state: ReplayState,
  readImage: NonNullable<ReplayState['options']['readImage']>,
): AgentTool {
  return {
    ...replayToolBase(definition),
    execute: async (_toolCallId, params, signal) => {
      signal?.throwIfAborted();
      const input = checkedInput(SaveMemoImageInputValidator, params, 'save_memo_image');
      if (!input.image_ref.startsWith('img_')) {
        throw new ToolError('image_ref is not visible in this conversation context');
      }
      const image = await readImage(input.image_ref, signal ?? new AbortController().signal);
      signal?.throwIfAborted();
      const uri = `pwblob://${newMemoBlobId()}`;
      state.savedImages.set(uri, image);
      return {
        content: [{ type: 'text' as const, text: `Saved image as ${uri}.` }],
        details: { blob_uri: uri, mime: image.mimeType, byte_size: Buffer.byteLength(image.data, 'base64') },
      };
    },
  };
}

/** Runs a plugin's simulation under the definition the current registry shows the model. */
function simulatedCapability(definition: ReplayToolDefinition, simulation: SimulatedTool): ExecutableCapability {
  const validator = Compile(simulation.parameters);
  return capability(
    {
      ...replayToolBase(definition),
      execute: async (_toolCallId, params, signal) => {
        signal?.throwIfAborted();
        const { text, details } = simulation.run(checkedInput(validator, params, definition.name) as never);
        return { content: [{ type: 'text' as const, text }], details };
      },
    },
    false,
  );
}

function replayBlockedCapability(definition: ReplayToolDefinition): ExecutableCapability {
  return capability(
    {
      ...replayToolBase(definition),
      execute: async (_toolCallId, _params, signal) => {
        signal?.throwIfAborted();
        throw new ToolError(`replay blocks capability ${definition.name}: no production executor is wired`);
      },
    },
    false,
  );
}

function recordExecuteDispatch(
  state: ReplayState,
  toolCallId: string,
  params: unknown,
  registeredCapabilities: ReadonlySet<string>,
): void {
  if (typeof params !== 'object' || params === null) {
    return;
  }
  const request = params as Record<string, unknown>;
  const action = typeof request.action === 'string' ? request.action : undefined;
  const target = typeof request.tool === 'string' ? request.tool : undefined;
  const dispatches = state.dispatches;
  if (action === 'call' && target !== undefined) {
    const synthetic =
      registeredCapabilities.has(target) &&
      (SYNTHETIC_CAPABILITIES.has(target) || state.options.simulations?.has(target) === true);
    const imageInput = request.input as { image_ref?: unknown } | undefined;
    const localImage =
      target === 'read_image' &&
      typeof imageInput?.image_ref === 'string' &&
      state.savedImages.has(imageInput.image_ref);
    const readsImage =
      (target === 'read_image' || target === 'save_memo_image') && state.options.readImage !== undefined;
    dispatches.push({
      tool_call_id: toolCallId,
      tool_name: 'execute',
      mode:
        registeredCapabilities.has(target) && readsImage && !localImage
          ? 'live_read'
          : synthetic || (registeredCapabilities.has(target) && localImage)
            ? 'synthetic'
            : 'blocked',
      capability: target,
    });
    return;
  }
  if (action === 'search' || action === 'help') {
    dispatches.push({ tool_call_id: toolCallId, tool_name: 'execute', mode: 'synthetic' });
  }
}

export function checkedInput<T>(validator: { Check(value: unknown): value is T }, value: unknown, toolName: string): T {
  if (!validator.Check(value)) {
    throw new ToolError(`${toolName} input does not match the tool schema`);
  }
  return value;
}
