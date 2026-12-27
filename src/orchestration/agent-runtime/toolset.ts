/**
 * The tools of one invocation: which exist, in which order, and how each is
 * wired to the runtime's services.
 *
 * A live run, the scene preview and the fit check all come out of
 * `assembleTools`, so a primitive added there is run, replayed and counted
 * against the context window without a second list to keep in step.
 */
import type { AgentTool } from '@earendil-works/pi-agent-core';
import type { Api, Model } from '@earendil-works/pi-ai';
import { createEndInvocationTool } from '../../capabilities/end-invocation-tool.ts';
import { capability, createExecuteTool, type ExecutableCapability } from '../../capabilities/execute-tool.ts';
import { MCP_SKILL_INDEX_MAX_CHARACTERS, type McpSkillSource } from '../../capabilities/mcp/skill-source.ts';
import { createMemberProfileTool } from '../../capabilities/member-profile.ts';
import { createReadTool } from '../../capabilities/read-tool.ts';
import { createSendTools } from '../../capabilities/send/index.ts';
import { sendPolicy } from '../../capabilities/send/policy.ts';
import type { SendToolEnvironment } from '../../capabilities/send/support.ts';
import { createTyping } from '../../capabilities/typing-tool.ts';
import { createGroupMemoryReadTools, groupMemoryReadToolDefinitions } from '../../context/group-memory/tools/index.ts';
import { MemoPadStore } from '../../context/memo-pad/store.ts';
import { createMemoReadTools } from '../../context/memo-pad/tools/index.ts';
import type { RawConfig } from '../../platform/config/index.ts';
import { hostExecutionProfile, policyScopeChatId } from '../../platform/host-profile.ts';
import { hostSystemResources } from '../../platform/host-prompts.ts';
import type { HostKind } from '../../platform/im-host/identity.ts';
import { type ImHost, unwiredImHost } from '../../platform/im-host/index.ts';
import {
  type CapabilityRefResolver,
  type InvocationContext,
  unavailableCapabilities,
} from '../../platform/invocation-context.ts';
import { type SystemResources, scopedSystemResources } from '../../platform/system-resources.ts';
import { createZzzTool, isLowDailyTokenBudget, readDailyTokenBudget } from '../../store/sleep.ts';
import { createToolAudit } from '../../store/tool-audit.ts';
import { hostFor } from './services.ts';
import { validateToolRegistry } from './tool-registry.ts';
import type { RuntimeServices } from './types.ts';

/** How the tools of a live run report back to it; a registry nobody executes has no use for them. */
export interface RunToolHooks {
  /** The send barrier; absent when it is off. */
  readonly holdForNewMessages?: SendToolEnvironment['holdForNewMessages'];
  readonly onDuplicateSend?: () => void;
  readonly onSendOutcome?: SendToolEnvironment['onSendOutcome'];
  readonly onEndInvocation?: () => void;
}

export interface RunToolsInput {
  readonly context: InvocationContext;
  readonly config: RawConfig;
  readonly deadline: number;
  /** Resolves the refs the model names in tool arguments. */
  readonly refs: CapabilityRefResolver;
  /** What `execute` dispatches to. */
  readonly executable: readonly ExecutableCapability[];
  /** The sleep tool, while the budget exposes it. */
  readonly zzz?: AgentTool | undefined;
  readonly hooks?: RunToolHooks;
}

/** A run's input once everything that depends on its Chat has been looked up. */
interface ToolsetParts extends RunToolsInput {
  readonly host: ImHost;
  readonly resources: SystemResources;
  readonly mcpSkills: McpSkillSource | undefined;
  readonly groupMemoryTools: typeof createGroupMemoryReadTools;
  /** Directly exposed non-primitive tools. */
  readonly additional: readonly AgentTool[];
}

function assembleTools(services: RuntimeServices, parts: ToolsetParts): readonly AgentTool[] {
  const { store, configStore } = services;
  const { context, config, deadline, host, refs, hooks = {} } = parts;
  const conversation = services.conversation(context);
  const { send, sendReply } = createSendTools({
    ...sendPolicy(config.agent, hooks.onDuplicateSend),
    store,
    host,
    conversation,
    context,
    capabilities: refs,
    deadline,
    bot: liveBot(services.bot, context.hostKind),
    ...(hooks.onSendOutcome === undefined ? {} : { onSendOutcome: hooks.onSendOutcome }),
    ...(hooks.holdForNewMessages === undefined ? {} : { holdForNewMessages: hooks.holdForNewMessages }),
    ...(services.imageGeneration === undefined ? {} : { imageGeneration: services.imageGeneration }),
    ...(services.mediaFiles === undefined ? {} : { mediaFiles: services.mediaFiles }),
  });
  const audit = createToolAudit(store, context.invocationId);
  return [
    createReadTool({ store, context, resources: parts.resources, mcpSkills: parts.mcpSkills }),
    // Registered on every host, like `send`: one whose host has no profile
    // reader refuses at call time with a stable error instead of vanishing from
    // the registry between runs.
    createMemberProfileTool({
      store,
      context,
      conversation,
      profiles: host.profiles ?? (() => undefined),
      ...(services.toolImageStore === undefined ? {} : { storeImage: services.toolImageStore }),
    }),
    ...createMemoReadTools({ store, memoPad: new MemoPadStore(store.orm), context }),
    ...parts.groupMemoryTools({ store, configStore, context, capabilities: refs }),
    send,
    sendReply,
    createExecuteTool({ audit, capabilities: parts.executable }),
    ...parts.additional,
    // Before `zzz`, whose exposure changes mid-run, so toggling that one never
    // moves this one.
    ...(config.agent.end_invocation_enabled === true
      ? [createEndInvocationTool({ audit, onEnd: hooks.onEndInvocation ?? (() => {}) })]
      : []),
    ...(parts.zzz === undefined ? [] : [parts.zzz]),
  ];
}

/** The tools a run of `input.context` may call, as its Chat and host allow them. */
export function createRunTools(services: RuntimeServices, input: RunToolsInput): readonly AgentTool[] {
  const { context, config, deadline, refs } = input;
  const { hostKind, conversationId } = context;
  const { skillVisibility, systemResources } = services;
  return assembleTools(services, {
    ...input,
    host: hostFor(services, hostKind),
    resources: hostSystemResources(
      skillVisibility === undefined
        ? systemResources
        : scopedSystemResources(systemResources, (skill) => skillVisibility(skill, { hostKind, conversationId })),
      hostKind,
    ),
    mcpSkills: services.mcpSkills?.(context, config),
    groupMemoryTools: createGroupMemoryReadTools,
    additional: services.additionalTools?.(context, deadline, refs, config) ?? [],
  });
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
  const refs = unavailableCapabilities();
  const deadline = Number.MAX_SAFE_INTEGER;
  const executable = [
    capability(createRunTyping(services, context, new AbortController().signal).tool, false),
    ...(services.capabilityTools?.(context, deadline, refs) ?? []),
  ];
  const profile = hostExecutionProfile(context.hostKind);
  const sleepy =
    profile.sleep &&
    isLowDailyTokenBudget(
      readDailyTokenBudget(services.store.orm, config.agent.daily_budget.max_tokens, { scope: profile.budgetScope }),
    );
  const zzz = sleepy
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
    : undefined;
  return {
    tools: createRunTools(services, { context, config, deadline, refs, executable, zzz }),
    capabilities: executable.map((entry) => entry.tool),
  };
}

/** Checks that a registry with `additional` in it fits `model`'s context window. */
export function validateAdditionalTools(
  services: RuntimeServices,
  context: InvocationContext,
  additional: readonly AgentTool[],
  model: Model<Api>,
): void {
  const tools = assembleTools(services, {
    context,
    config: services.configStore.current().config,
    deadline: Number.MAX_SAFE_INTEGER,
    refs: unavailableCapabilities(),
    executable: [],
    // The fit check only sizes tool definitions and never reaches a transport, so
    // a host this process does not carry (its connection is not wired here) is
    // measured through an unwired one instead of failing the check.
    host: services.hosts[context.hostKind] ?? unwiredImHost(context.hostKind, 'The registry fit check never delivers'),
    resources: services.systemResources,
    // The index is per Chat and per moment, so the fit check reserves its
    // cap instead of whatever the servers publish right now — as non-ASCII
    // text, which the estimator charges a token per character, so a CJK
    // index cannot outgrow the reservation.
    mcpSkills:
      services.mcpSkills === undefined
        ? undefined
        : { index: '汉'.repeat(MCP_SKILL_INDEX_MAX_CHARACTERS), readText: unreadableMcpSkills },
    // Counted unconditionally: the preview context has no Chat, but any
    // Chat receives these tools at run time.
    groupMemoryTools: groupMemoryReadToolDefinitions,
    additional,
  });
  validateToolRegistry(tools, model.contextWindow);
}

async function unreadableMcpSkills(): Promise<never> {
  throw new Error('The fit check never reads a document');
}

/** The typing capability of one conversation and the indicator behind it. */
export function createRunTyping(services: RuntimeServices, context: InvocationContext, signal: AbortSignal) {
  const host = hostFor(services, context.hostKind);
  const conversation = services.conversation(context);
  return createTyping(host.activity, { conversation, policy: host.policy(conversation) }, signal);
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
