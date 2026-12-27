import { ContextBuilder } from '../../context/builder/index.ts';
import { ContextRefStore } from '../../context/refs.ts';
import { ConversationContextStore } from '../../context/store/index.ts';
import { KeyedSemaphore } from '../../platform/concurrency.ts';
import type { HostKind } from '../../platform/im-host/identity.ts';
import type { ImHost } from '../../platform/im-host/index.ts';
import { ConversationRuntime } from '../conversation-runtime.ts';
import type { AgentRuntimeOptions, RuntimeServices } from './types.ts';

/** Adds what the runtime builds for itself to what its host supplied. */
export function createRuntimeServices(options: AgentRuntimeOptions): RuntimeServices {
  const contextSettings = () => options.configStore.current().config.agent.context;
  const refs = new ContextRefStore(options.store, { ttlHours: () => contextSettings().ref_ttl_hours });
  const contextInjectors = options.contextInjectors ?? [];
  return {
    ...options,
    contextInjectors,
    modelGate: options.modelGate ?? new KeyedSemaphore(),
    conversationRuntime:
      options.conversationRuntime ??
      new ConversationRuntime({ agentCacheSize: () => contextSettings().agent_cache_size }),
    contexts: new ConversationContextStore(options.store),
    refs,
    contextBuilder: new ContextBuilder(options.store, refs, options.systemResources.skills, contextInjectors),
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
