/**
 * The live Discord instance and the adapters that follow it.
 *
 * One process keeps one holder for its whole lifetime; the connection manager
 * swaps the instance inside it when it starts or stops one. Every adapter
 * resolves the current instance at call time, so nothing else has to be
 * rebuilt and a process with no instance still answers deterministically.
 */

import type { DiscordIdentity } from './identity.ts';
import type { DiscordTransport } from './transport.ts';

/** What one running Discord connection exposes to the adapters. */
export interface DiscordInstance {
  readonly transport: DiscordTransport;
  readonly token: string;
  readonly me: DiscordIdentity;
}

/**
 * The single slot every Discord-facing adapter reads. Setting `undefined` stops
 * forwarding immediately.
 */
export class DiscordInstanceHolder {
  #instance: DiscordInstance | undefined;

  get current(): DiscordInstance | undefined {
    return this.#instance;
  }

  get identity(): DiscordIdentity | undefined {
    return this.#instance?.me;
  }

  set(instance: DiscordInstance | undefined): void {
    this.#instance = instance;
  }

  /** The REST transport of the current instance, if one is running. */
  transport(): DiscordTransport | undefined {
    return this.#instance?.transport;
  }
}
