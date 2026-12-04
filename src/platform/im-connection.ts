/**
 * Process-local connection state for every instant-messaging integration.
 *
 * The registry is deliberately transport-neutral: a namespace is an IM host
 * kind (`telegram` today, `discord`/`whatsapp`/`slack` later), and nothing in
 * here knows how a connection is established. State lives only in memory: a
 * restarted process derives it again, and there is no ledger to migrate.
 */

import type { HostKind } from './im-host/identity.ts';

/**
 * The IM integrations a process may hold a connection for: every host kind.
 * A host whose `connection` trait is `none` never registers a slot and stays
 * `disabled` here; readiness gates on the trait before asking the registry.
 */
export type ImNamespace = HostKind;

/** Why an IM connection is unusable because of its configuration. */
export type ImConnectionConfigError =
  | 'unauthorized'
  | 'conflict'
  | 'token_unreadable'
  /** The platform refused a privileged capability the bot needs (Discord's Message Content intent). */
  | 'intent_missing'
  /** The platform refused the shape of the session for good (Discord's shard, API version and intent-bitfield close codes). */
  | 'gateway_refused';

/** The identity the IM service last reported for itself. */
export interface ImConnectionBot {
  readonly id: string;
  readonly username: string | null;
}

interface ImConnectionCommon {
  /** When this state was entered, as a canonical ISO-8601 timestamp. */
  readonly since: string;
  /** The last identity known for this namespace, when one was ever obtained. */
  readonly bot?: ImConnectionBot;
}

export type ImConnectionState =
  | (ImConnectionCommon & { readonly status: 'disabled' })
  | (ImConnectionCommon & { readonly status: 'connected'; readonly bot: ImConnectionBot })
  | (ImConnectionCommon & { readonly status: 'network_error' })
  | (ImConnectionCommon & { readonly status: 'config_error'; readonly reason: ImConnectionConfigError });

/**
 * One state slot per IM namespace. A namespace that was never registered is
 * disabled: the process starts with no connection until something opens one.
 */
export class ImConnectionRegistry {
  readonly #states = new Map<ImNamespace, ImConnectionState>();
  readonly #startedAt: string;

  constructor(now: () => Date = () => new Date()) {
    this.#startedAt = now().toISOString();
  }

  get(namespace: ImNamespace): ImConnectionState {
    return this.#states.get(namespace) ?? { status: 'disabled', since: this.#startedAt };
  }

  set(namespace: ImNamespace, state: ImConnectionState): void {
    this.#states.set(namespace, state);
  }

  botOf(namespace: ImNamespace): ImConnectionBot | undefined {
    return this.#states.get(namespace)?.bot;
  }

  /**
   * Whether this namespace may execute work right now. A connection is ready
   * once it has an identity and is either healthy or merely suffering network
   * errors: a network-error instance keeps running, so the Scheduler still
   * lets its conversations start.
   */
  isReady(namespace: ImNamespace): boolean {
    const state = this.#states.get(namespace);
    if (state === undefined || state.bot === undefined) {
      return false;
    }
    return state.status === 'connected' || state.status === 'network_error';
  }
}

/**
 * Whether two states describe the same thing to a reader of the registry: same
 * status, same configuration-error reason and same bot. `since` is deliberately
 * ignored, so republishing an unchanged state does not look like a change.
 */
export function sameConnectionState(left: ImConnectionState, right: ImConnectionState): boolean {
  return (
    left.status === right.status &&
    (left.status === 'config_error' ? right.status === 'config_error' && left.reason === right.reason : true) &&
    left.bot?.id === right.bot?.id &&
    left.bot?.username === right.bot?.username
  );
}

/**
 * Whether one host's work may start right now.
 *
 * The registry answers for a live connection; this gate adds the window in
 * which a connection is being replaced. Between "stop the old instance" and
 * "the new one is ready" neither state is a usable one, and starting a run
 * then would hand it to an instance that is about to disappear.
 */
export class ImConnectionReadiness {
  readonly #connections: Pick<ImConnectionRegistry, 'isReady'>;
  readonly #namespace: ImNamespace;
  #transitioning = false;

  constructor(connections: Pick<ImConnectionRegistry, 'isReady'>, namespace: ImNamespace) {
    this.#connections = connections;
    this.#namespace = namespace;
  }

  isReady(): boolean {
    return !this.#transitioning && this.#connections.isReady(this.#namespace);
  }

  beginTransition(): void {
    this.#transitioning = true;
  }

  endTransition(): void {
    this.#transitioning = false;
  }
}
