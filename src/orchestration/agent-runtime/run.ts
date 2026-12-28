import { createCapabilityResolver } from '../../context/refs.ts';
import { configuredToolSchemaKeywords } from '../../platform/config/index.ts';
import { completeAgentSettings } from '../../platform/config/resolve.ts';
import { hostExecutionProfile } from '../../platform/host-profile.ts';
import { InvocationContextState } from '../../platform/invocation-context.ts';
import type { InvocationConfigSnapshot } from '../../platform/runtime-config.ts';
import type { SystemSkill } from '../../platform/system-resources.ts';
import { estimateTextTokens } from '../../platform/token-estimate.ts';
import {
  createZzzTool,
  type DailyTokenBudget,
  isLowDailyTokenBudget,
  readDailyTokenBudget,
} from '../../store/sleep.ts';
import { withToolCallOrigins } from '../../store/tool-call-origin.ts';
import { RepeatedToolFailure } from '../repeated-tool-failure.ts';
import type { InvocationOutcome } from '../scheduler/index.ts';
import {
  logContextPromptChanged,
  logContextRebuilt,
  logZzzExposure,
  recordSystemPrompt,
  scopeChatId,
} from './observability.ts';
import { createAgentRun } from './run-agent.ts';
import { executeRun } from './run-finish.ts';
import { bindRequestHooks, subscribeRunEvents } from './run-hooks.ts';
import { createRoundControl } from './run-round.ts';
import { bindTurnHooks } from './run-turns.ts';
import { toolRegistryTokenLimit } from './tool-registry.ts';
import type { RunScope, RunState, RuntimeServices } from './types.ts';

/**
 * One invocation from snapshot to outcome. The phases run in this order and
 * share one `RunScope`: open the run and bind the agent, build the round
 * control, bind the request and turn hooks, subscribe the transcript writers,
 * then drive the loop. Each phase receives the same live objects by reference.
 */
export async function runInvocation(
  services: RuntimeServices,
  invocationId: bigint,
  snapshot: InvocationConfigSnapshot,
  schedulerSignal: AbortSignal,
): Promise<InvocationOutcome> {
  // Every runtime-policy read below comes from the snapshot this run was
  // started with; the global daily budget and debug recording switch are re-read live. The snapshot
  // carries its own model registry, so a configuration published while this
  // run is in flight never reaches it — neither its models nor its provider
  // connections — and a model that is no longer registered fails the run
  // instead of silently falling back.
  const config = snapshot.config;
  const identity = services.contextBuilder.identity(config, invocationId);
  // The host resolved this policy once, when the run started. Reading it back
  // here keeps a Telegram chat entry and a room on the same code path. The
  // queue gates on the same check, but a reload may have dropped the identity
  // triple between queuing and launch; abort instead of erroring.
  const settings = completeAgentSettings(identity.policy.agent);
  if (settings === undefined) {
    return { state: 'aborted', reason: 'agent_unconfigured' };
  }
  const model = snapshot.models.getModel(settings.provider, settings.model);
  if (model === undefined) {
    throw new Error(`Agent model ${settings.provider}/${settings.model} is not registered`);
  }
  // The declared keyword profile of the agent model decides what its tool
  // definitions may carry; the snapshot is read so a reload cannot change the
  // schema mid-run.
  const toolSchemaKeywords = configuredToolSchemaKeywords(config, settings.provider, settings.model);
  const supportsImages = model.input.includes('image');
  const stable = services.contextBuilder.buildSystemPrompt(
    config,
    identity,
    supportsImages,
    {
      provider: model.provider,
      model: model.id,
    },
    services.skillVisibility === undefined
      ? undefined
      : {
          skillFilter: (skill: SystemSkill) =>
            services.skillVisibility?.(skill, {
              hostKind: identity.hostKind,
              conversationId: identity.conversationId,
            }) ?? true,
        },
  );
  // The retained transcript must fit this run's model window, so reserve the
  // most the tool registry may take alongside the stable prompt and the output
  // budget; a hot reload that lowers either model limit or lengthens the prompt
  // then rebuilds an oversized Context on this run's first open instead of
  // seeding a transcript the provider would reject.
  const promptTokens = estimateTextTokens(stable.systemPrompt);
  const toolReserveTokens = Math.ceil(toolRegistryTokenLimit(model.contextWindow));
  const maxRetainedTokens = Math.max(
    0,
    Math.floor(model.contextWindow * config.agent.context_stop_ratio) -
      model.maxTokens -
      promptTokens -
      toolReserveTokens,
  );
  const opened = services.contexts.open(identity.conversationId, stable.systemPromptHash, {
    budget: {
      contextWindow: model.contextWindow,
      maxOutputTokens: model.maxTokens,
      maxRetainedTokens,
    },
  });
  const header = opened.header;
  if (opened.rebuilt !== null) {
    services.conversationRuntime.forget(identity.conversationId);
    logContextRebuilt(identity, stable.systemPromptHash, opened.rebuilt);
  } else if (opened.replacedPromptHash !== null) {
    // `createAgentRun` replaces an Agent cached under the old prompt.
    logContextPromptChanged(identity, opened.replacedPromptHash, stable.systemPromptHash);
  }
  recordSystemPrompt(services, invocationId, stable);
  const startedAt = Date.now();
  const deadline = startedAt + config.agent.context.max_wall_clock_seconds * 1_000;
  const timeoutSignal = AbortSignal.timeout(Math.max(1, deadline - Date.now()));
  const signal = AbortSignal.any([schedulerSignal, timeoutSignal]);
  const contextState = new InvocationContextState({
    invocationId,
    conversationId: identity.conversationId,
    hostKind: identity.hostKind,
    language: identity.language,
    hostChatId: identity.hostChatId,
    internalChatId: identity.internalChatId,
    threadId: identity.threadId,
    completion: identity.completion,
  });
  // The host profile decides what this identity may reach. Nothing below
  // falls back to the Telegram defaults when the host is the Playground.
  const profile = hostExecutionProfile(identity.hostKind);
  const bypassDailyBudget = (): boolean =>
    profile.budgetBypass && contextState.completion?.delivery.bypassDailyBudget === true;
  const dailyBudget = (): DailyTokenBudget =>
    readDailyTokenBudget(services.store.orm, services.configStore.current().config.agent.daily_budget.max_tokens, {
      scope: profile.budgetScope,
    });
  contextState.setSystemPrompt(stable.systemPrompt);
  const capabilities = createCapabilityResolver(services.refs, header);
  const state: RunState = {
    turns: 0,
    turnsSinceInjection: 0,
    toolCalls: 0,
    estimatedInputTokens: 0,
    sendUsed: false,
    nudged: false,
    sleepRequested: false,
    endRequested: false,
    modelBudgetBlocked: false,
    contextClosing: false,
    barrierSpent: false,
    duplicateSendRejections: 0,
    consecutiveSilentSends: 0,
    stopReason: 'completed',
  };
  const repeatedFailure = new RepeatedToolFailure();
  const zzz = profile.sleep
    ? createZzzTool({
        orm: services.store.orm,
        invocationId,
        chatId: scopeChatId(identity),
        onSleep: () => {
          state.sleepRequested = true;
        },
      })
    : undefined;
  const initialBudget = dailyBudget();
  const zzzExposed = zzz !== undefined && !bypassDailyBudget() && isLowDailyTokenBudget(initialBudget);
  if (zzzExposed) {
    logZzzExposure(invocationId, scopeChatId(identity), initialBudget);
  }

  const scope: RunScope = {
    services,
    invocationId,
    snapshot,
    config,
    identity,
    settings,
    model,
    toolSchemaKeywords,
    supportsImages,
    stable,
    header,
    deadline,
    timeoutSignal,
    signal,
    contextState,
    profile,
    bypassDailyBudget,
    dailyBudget,
    capabilities,
    state,
    repeatedFailure,
    zzz,
  };
  const run = createAgentRun(scope, zzzExposed);
  const round = createRoundControl(scope, run);
  return withToolCallOrigins(invocationId, (recordOrigin) => {
    bindRequestHooks(scope, run, recordOrigin);
    bindTurnHooks(scope, run, round);
    const unsubscribe = subscribeRunEvents(scope, run, round);
    return executeRun(scope, run, round, unsubscribe);
  });
}
