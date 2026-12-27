import type { AgentTool } from '@earendil-works/pi-agent-core';
import type { Api, Model } from '@earendil-works/pi-ai';
import type { RawConfig } from '../../platform/config/index.ts';
import type { InvocationContext } from '../../platform/invocation-context.ts';
import type { InvocationConfigSnapshot } from '../../platform/runtime-config.ts';
import type { ConversationRuntime } from '../conversation-runtime.ts';
import type { InvocationOutcome } from '../scheduler/index.ts';
import { logInvocationError } from './observability.ts';
import { runInvocation } from './run.ts';
import { createRuntimeServices } from './services.ts';
import { sceneToolDefinitions, validateAdditionalTools } from './toolset.ts';
import type { AgentRuntimeOptions, RuntimeServices } from './types.ts';

/**
 * The agent side of an invocation. The class is the public surface over one set
 * of services; the invocation lifecycle, the tool registry, the transcript
 * helpers and the audit writers live in the sibling modules in this directory
 * and take those services plus one run's live state by reference.
 */
export class AgentRuntime {
  readonly #services: RuntimeServices;

  constructor(options: AgentRuntimeOptions) {
    this.#services = createRuntimeServices(options);
  }

  get conversationRuntime(): ConversationRuntime {
    return this.#services.conversationRuntime;
  }

  /**
   * Checks the per-invocation tool registry against a model's context window.
   * The model is passed in because the caller resolves it: `/model` switches and
   * reloads validate against the model the run will actually get, which is not
   * the one this runtime was constructed with.
   */
  validateAdditionalTools(context: InvocationContext, additionalTools: readonly AgentTool[], model: Model<Api>): void {
    validateAdditionalTools(this.#services, context, additionalTools, model);
  }

  /** Current definitions only; scene tests never receive these production executors. */
  sceneToolDefinitions(
    context: InvocationContext,
    config: RawConfig,
  ): {
    readonly tools: readonly AgentTool[];
    readonly capabilities: readonly AgentTool[];
  } {
    return sceneToolDefinitions(this.#services, context, config);
  }

  async run(
    invocationId: bigint,
    snapshot: InvocationConfigSnapshot,
    schedulerSignal: AbortSignal,
  ): Promise<InvocationOutcome> {
    try {
      return await runInvocation(this.#services, invocationId, snapshot, schedulerSignal);
    } catch (error) {
      // The scheduler persists an outcome vocabulary, not a message, so an error
      // that escapes the run would leave `completion_reason: 'invocation_error'`
      // and nothing else. A stored row that no longer decodes once did exactly
      // that and failed every invocation of one conversation until someone read
      // the database by hand; the message has to reach the log.
      if (!schedulerSignal.aborted) {
        logInvocationError(this.#services, invocationId, error);
      }
      throw error;
    }
  }
}
