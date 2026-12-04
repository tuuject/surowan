import { createHash } from 'node:crypto';
import type { AgentTool } from '@earendil-works/pi-agent-core';
import {
  type Api,
  type AssistantMessage,
  type AssistantMessageEventStream,
  createAssistantMessageEventStream,
  type Model,
  type Usage,
} from '@earendil-works/pi-ai';
import { and, eq, sql } from 'drizzle-orm';
import { capability, createExecuteTool, type ExecutableCapability } from '../../capabilities/execute-tool.ts';
import { createEndInvocationTool } from '../../capabilities/end-invocation-tool.ts';
import { createMemberProfileTool } from '../../capabilities/member-profile.ts';
import { MCP_SKILL_INDEX_MAX_CHARACTERS } from '../../capabilities/mcp/skill-source.ts';
import { createReadTool } from '../../capabilities/read-tool.ts';
import { createSendTools } from '../../capabilities/send/index.ts';
import { createTyping } from '../../capabilities/typing-tool.ts';
import { createGroupMemoryReadTools, groupMemoryReadToolDefinitions } from '../../context/group-memory/tools/index.ts';
import { MemoPadStore } from '../../context/memo-pad/store.ts';
import { createMemoReadTools } from '../../context/memo-pad/tools/index.ts';
import { createCapabilityResolver } from '../../context/refs.ts';
import type { ContextHeader } from '../../context/store/types.ts';
import type { RawConfig } from '../../platform/config/index.ts';
import { hostExecutionProfile, policyScopeChatId } from '../../platform/host-profile.ts';
import type { HostKind } from '../../platform/im-host/identity.ts';
import { type ImHost, unwiredImHost } from '../../platform/im-host/index.ts';
import {
  type CapabilityRefResolver,
  type InvocationContext,
  unavailableCapabilities,
} from '../../platform/invocation-context.ts';
import { estimateTextTokens } from '../../platform/token-estimate.ts';
import { hostSystemResources } from '../../platform/host-prompts.ts';
import { scopedSystemResources } from '../../platform/system-resources.ts';
import { agentMessages, buckets, invocations } from '../../store/schema/index.ts';
import { createZzzTool, isLowDailyTokenBudget, readDailyTokenBudget } from '../../store/sleep.ts';
import { createToolAudit } from '../../store/tool-audit.ts';
import { duplicateSendGuard, emptyTextHandling, type SendToolEnvironment } from '../../capabilities/send/support.ts';
import type { RuntimeServices } from './types.ts';

/**
 * The member-profile primitive, registered on every host.
 *
 * It follows `send`: the tool is always part of the surface, and one whose host
 * has no profile reader refuses at call time with a stable error instead of
 * vanishing from the registry between runs.
 */
function memberProfileTool(services: RuntimeServices, host: ImHost, context: InvocationContext): AgentTool {
  const profiles = host.profiles;
  const storeImage = services.toolImageStore;
  return createMemberProfileTool({
    store: services.store,
    context,
    conversation: services.conversation(context),
    profiles: profiles ?? (() => undefined),
    ...(storeImage === undefined ? {} : { storeImage }),
  });
}

/**
 * The bot account of one host as the send tool reads it. A per-host source is
 * read on every access, not copied: a replaced token renames the bot without a
 * new tool.
 */
function liveBot(source: RuntimeServices['bot'], host: HostKind): SendToolEnvironment['bot'] {
  if (typeof source !== 'function') {
    return source;
  }
  return {
    get id() {
      return source(host).id;
    },
    get displayName() {
      return source(host).displayName;
    },
    get username() {
      return source(host).username;
    },
  };
}

/** The host bound to one kind of conversation, or a clear failure. */
export function hostFor(services: RuntimeServices, kind: HostKind): ImHost {
  const host = services.hosts[kind];
  if (host === undefined) {
    throw new Error(`no "${kind}" host is bound to this process`);
  }
  return host;
}

export function sendRateLimit(config: RawConfig): { sendsPerWindow: number; windowSeconds: number } {
  return {
    sendsPerWindow: config.agent.rate_limits.sends_per_window,
    windowSeconds: config.agent.rate_limits.window_seconds,
  };
}

/**
 * Checks the per-invocation tool registry against a model's context window.
 * The model is passed in because the caller resolves it: `/model` switches and
 * reloads validate against the model the run will actually get, which is not
 * the one this runtime was constructed with.
 */
export function validateAdditionalTools(
  services: RuntimeServices,
  context: InvocationContext,
  additionalTools: readonly AgentTool[],
  model: Model<Api>,
): void {
  const config = services.configStore.current().config;
  // The fit check only sizes tool definitions and never reaches a transport, so
  // a host this process does not carry (its connection is not wired here) is
  // measured through an unwired one instead of failing the check.
  const host =
    services.hosts[context.hostKind] ?? unwiredImHost(context.hostKind, 'The registry fit check never delivers');
  const { send, sendReply } = createSendTools({
    store: services.store,
    host,
    conversation: services.conversation(context),
    context,
    capabilities: staticCapabilities(),
    sendRateLimit: sendRateLimit(config),
    maxTextLength: config.agent.send_max_text_length,
    disallowBlankLines: config.agent.send_disallow_blank_lines === true,
    allowReplyMessageMultipleTimes: config.agent.allow_reply_message_multiple_times === true,
    ...duplicateSendGuard(config.agent.send_duplicate_guard_enabled),
    deadline: Number.MAX_SAFE_INTEGER,
    bot: liveBot(services.bot, context.hostKind),
  });
  const memoPad = new MemoPadStore(services.store.orm);
  validateToolRegistry(
    [
      createReadTool({
        store: services.store,
        context,
        resources: services.systemResources,
        // The index is per Chat and per moment, so the fit check reserves its
        // cap instead of whatever the servers publish right now — as non-ASCII
        // text, which the estimator charges a token per character, so a CJK
        // index cannot outgrow the reservation.
        ...(services.mcpSkills === undefined
          ? {}
          : { mcpSkills: { index: '汉'.repeat(MCP_SKILL_INDEX_MAX_CHARACTERS), readText: unreadableMcpSkills } }),
      }),
      memberProfileTool(services, host, context),
      ...createMemoReadTools({ store: services.store, memoPad, context }),
      // Counted unconditionally: the preview context has no Chat, but any
      // Chat receives these tools at run time.
      ...groupMemoryReadToolDefinitions({
        store: services.store,
        configStore: services.configStore,
        context,
        capabilities: staticCapabilities(),
      }),
      send,
      sendReply,
      createExecuteTool({ audit: createToolAudit(services.store, context.invocationId), capabilities: [] }),
      ...additionalTools,
      ...endInvocationTools(services, context, config),
    ],
    model.contextWindow,
  );
}

async function unreadableMcpSkills(): Promise<never> {
  throw new Error('The fit check never reads a document');
}

/** Current definitions only; scene tests never receive these production executors. */
export function sceneToolDefinitions(
  services: RuntimeServices,
  context: InvocationContext,
  config: RawConfig,
): {
  readonly tools: readonly AgentTool[];
  readonly capabilities: readonly AgentTool[];
} {
  const resolver = unavailableCapabilities();
  const deadline = Number.MAX_SAFE_INTEGER;
  const capabilities = [
    capability(
      createTyping(
        hostFor(services, context.hostKind).activity,
        {
          conversation: services.conversation(context),
          policy: hostFor(services, context.hostKind).policy(services.conversation(context)),
        },
        new AbortController().signal,
      ).tool,
      false,
    ),
    ...(services.capabilityTools?.(context, deadline, resolver) ?? []),
  ];
  return {
    tools: buildTools(
      services,
      context,
      config,
      deadline,
      resolver,
      capabilities,
      hostExecutionProfile(context.hostKind).sleep &&
        isLowDailyTokenBudget(
          readDailyTokenBudget(services.store.orm, config.agent.daily_budget.max_tokens, {
            scope: hostExecutionProfile(context.hostKind).budgetScope,
          }),
        )
        ? createZzzTool({
            orm: services.store.orm,
            invocationId: context.invocationId,
            // A scene preview context is synthetic (internal id 0): it has no
            // stored chat row and never reaches a transport, so its scope is
            // the explicit 0n. A real context goes through policyScopeChatId —
            // a config host missing its native id fails loudly there.
            chatId:
              context.internalChatId === 0n
                ? 0n
                : policyScopeChatId(context.hostKind, {
                    hostChatId: context.hostChatId,
                    chatId: context.internalChatId,
                  }),
            onSleep: () => {},
          })
        : undefined,
    ),
    capabilities: capabilities.map((entry) => entry.tool),
  };
}

export function buildTools(
  services: RuntimeServices,
  target: InvocationContext,
  config: RawConfig,
  deadline: number,
  capabilities: CapabilityRefResolver,
  executableCapabilities: readonly ExecutableCapability[],
  zzz?: AgentTool,
  holdForNewMessages?: () => boolean,
  onDuplicateSend?: () => void,
  onSendOutcome?: (outcome: 'published' | 'silent') => void,
  onEndInvocation?: () => void,
): readonly AgentTool[] {
  const host = hostFor(services, target.hostKind);
  const { send, sendReply } = createSendTools({
    store: services.store,
    host,
    conversation: services.conversation(target),
    context: target,
    capabilities,
    sendRateLimit: sendRateLimit(config),
    maxTextLength: config.agent.send_max_text_length,
    disallowBlankLines: config.agent.send_disallow_blank_lines === true,
    allowReplyMessageMultipleTimes: config.agent.allow_reply_message_multiple_times === true,
    ...duplicateSendGuard(config.agent.send_duplicate_guard_enabled, onDuplicateSend),
    ...emptyTextHandling(config.agent),
    ...(onSendOutcome === undefined ? {} : { onSendOutcome }),
    deadline,
    bot: liveBot(services.bot, target.hostKind),
    ...(holdForNewMessages === undefined ? {} : { holdForNewMessages }),
    ...(services.imageGeneration === undefined ? {} : { imageGeneration: services.imageGeneration }),
    ...(services.mediaFiles === undefined ? {} : { mediaFiles: services.mediaFiles }),
  });
  const skillVisibility = services.skillVisibility;
  const resources = hostSystemResources(
    skillVisibility === undefined
      ? services.systemResources
      : scopedSystemResources(services.systemResources, (skill) =>
          skillVisibility(skill, { hostKind: target.hostKind, conversationId: target.conversationId }),
        ),
    target.hostKind,
  );
  const memoPad = new MemoPadStore(services.store.orm);
  return [
    createReadTool({
      store: services.store,
      context: target,
      resources,
      mcpSkills: services.mcpSkills?.(target, config),
    }),
    memberProfileTool(services, host, target),
    ...createMemoReadTools({ store: services.store, memoPad, context: target }),
    ...createGroupMemoryReadTools({
      store: services.store,
      configStore: services.configStore,
      context: target,
      capabilities,
    }),
    send,
    sendReply,
    createExecuteTool({
      audit: createToolAudit(services.store, target.invocationId),
      capabilities: executableCapabilities,
    }),
    ...(services.additionalTools?.(target, deadline, capabilities, config) ?? []),
    ...endInvocationTools(services, target, config, onEndInvocation),
    ...(zzz === undefined ? [] : [zzz]),
  ];
}

/**
 * `end_invocation`, when the harness turns it on. It sits before `zzz`, whose
 * exposure changes mid-run, so toggling `zzz` never moves it.
 */
function endInvocationTools(
  services: RuntimeServices,
  target: InvocationContext,
  config: RawConfig,
  onEnd: () => void = () => {},
): readonly AgentTool[] {
  return config.agent.end_invocation_enabled === true
    ? [createEndInvocationTool({ audit: createToolAudit(services.store, target.invocationId), onEnd })]
    : [];
}

export function capabilitiesFor(services: RuntimeServices, header: ContextHeader): CapabilityRefResolver {
  return createCapabilityResolver(services.refs, header);
}

export function staticCapabilities(): CapabilityRefResolver {
  return unavailableCapabilities();
}

/**
 * Anchors the next batch's collection window at the moment the agent becomes
 * free. A batch that collected while the model was working (its messages
 * arrived mid-round) would otherwise be handed over the instant the round ends,
 * having collected far less than its bucket window.
 *
 * The window is the batch's own, recorded when it opened, not this run's
 * configuration snapshot: a reload after the run started still reaches a batch
 * opened since, and never one opened before.
 *
 * Extension-only: a batch whose own deadline is already later — one whose first
 * message arrived after this round ended — keeps it. The write is what also
 * re-schedules the scheduler, which recomputes its next wake from deadlines.
 */
export function deferCollectingBucket(services: RuntimeServices, conversationId: bigint, freeSince: number): void {
  const bucket = services.store.orm
    .select({ id: buckets.id, windowSeconds: buckets.windowSeconds })
    .from(buckets)
    .where(and(eq(buckets.conversationId, conversationId), eq(buckets.state, 'collecting')))
    .get();
  if (bucket === undefined) {
    return;
  }
  const atLeast = new Date(freeSince + Number(bucket.windowSeconds) * 1_000).toISOString();
  services.store.orm.run(
    sql`UPDATE buckets SET deadline_at = ${atLeast}, updated_at = ${new Date(freeSince).toISOString()}
       WHERE id = ${bucket.id} AND state = 'collecting' AND deadline_at < ${atLeast}`,
  );
}

export function recordToolRegistry(services: RuntimeServices, invocationId: bigint, tools: readonly AgentTool[]): void {
  const toolRegistryHash = createHash('sha256')
    .update(
      tools
        .map((tool) => JSON.stringify({ name: tool.name, description: tool.description, parameters: tool.parameters }))
        .join('\n'),
    )
    .digest('hex');
  const toolRegistry = tools.map((tool) => ({ name: tool.name, label: tool.label, description: tool.description }));
  services.store.orm
    .update(invocations)
    .set({ toolRegistryHash, toolRegistryJson: JSON.stringify(toolRegistry) })
    .where(eq(invocations.id, invocationId))
    .run();
}

export function recordAgentMessage(
  services: RuntimeServices,
  invocationId: bigint,
  role: 'assistant' | 'tool_result' | 'harness_nudge',
  text: string,
  thinking = '',
  toolCallId?: string,
): bigint {
  const sequence =
    services.store.orm
      .all<{ value: bigint }>(
        sql`SELECT COALESCE(MAX(sequence_no), 0) + 1 AS value FROM agent_messages WHERE invocation_id = ${invocationId}`,
      )
      .at(0)?.value ?? 1n;
  const created = services.store.orm
    .insert(agentMessages)
    .values({
      invocationId,
      sequenceNo: sequence,
      role,
      text,
      thinkingText: thinking,
      toolCallId,
      createdAt: new Date().toISOString(),
    })
    .returning({ id: agentMessages.id })
    .get();
  if (created === undefined) {
    throw new Error('agent_messages insert returned no row');
  }
  return created.id;
}

/** The exact definition string every tool estimate reads. */
function toolDefinitionJson(tool: AgentTool): string {
  return JSON.stringify({
    name: tool.name,
    description: tool.description,
    parameters: tool.parameters,
  });
}

export function estimateToolDefinitionTokens(tool: AgentTool): number {
  return estimateTextTokens(toolDefinitionJson(tool));
}

export function estimateToolRegistryTokens(tools: readonly AgentTool[]): number {
  return tools.reduce((total, tool) => total + estimateToolDefinitionTokens(tool), 0);
}

/** Character count for the injection character budget, not a token estimate. */
function estimateToolDefinitionCharacters(tool: AgentTool): number {
  return toolDefinitionJson(tool).length;
}

export function estimateToolRegistryCharacters(tools: readonly AgentTool[]): number {
  return tools.reduce((total, tool) => total + estimateToolDefinitionCharacters(tool), 0);
}

export function validateToolRegistry(tools: readonly AgentTool[], contextWindow: number): void {
  if (tools.length > 64) {
    throw new Error(`Tool registry has ${tools.length} tools; maximum is 64`);
  }
  if (estimateToolRegistryTokens(tools) > contextWindow * 0.1) {
    throw new Error('Tool registry exceeds 10% of the model context window');
  }
  const names = new Set<string>();
  for (const tool of tools) {
    if (names.has(tool.name)) {
      throw new Error(`Duplicate tool name: ${tool.name}`);
    }
    names.add(tool.name);
  }
}

export function errorStream(model: Model<Api>, errorMessage: string): AssistantMessageEventStream {
  const usage: Usage = {
    input: 0,
    output: 0,
    cacheRead: 0,
    cacheWrite: 0,
    totalTokens: 0,
    cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
  };
  const message: AssistantMessage = {
    role: 'assistant',
    content: [],
    api: model.api,
    provider: model.provider,
    model: model.id,
    usage,
    stopReason: 'error',
    errorMessage,
    timestamp: Date.now(),
  };
  const stream = createAssistantMessageEventStream();
  stream.push({ type: 'start', partial: message });
  stream.push({ type: 'error', reason: 'error', error: message });
  return stream;
}
