/**
 * The Gateway half of the real Discord link: the SDK's WebSocket manager behind
 * the narrow `DiscordGateway` seam, with the intents the bot subscribes to and a
 * sharding strategy that can be stopped for good. The REST half and the seams
 * themselves are in `transport.ts`.
 */

import type { REST } from '@discordjs/rest';
import {
  SimpleShardingStrategy,
  type WebSocketManager,
  type WebSocketShard,
  WebSocketShardEvents,
} from '@discordjs/ws';
import { GatewayIntentBits } from 'discord-api-types/v10';
import { DiscordPayloadError, parseReady } from './payloads.ts';
import type { DiscordGateway, DiscordGatewayEvent, DiscordSdkOptions } from './transport.ts';

/**
 * What the bot subscribes to: its guilds, their messages and the text of those
 * messages. Message Content is a privileged intent: without it a message that
 * does not mention the bot arrives with an empty body.
 */
export const DISCORD_INTENTS =
  GatewayIntentBits.Guilds | GatewayIntentBits.GuildMessages | GatewayIntentBits.MessageContent;

/**
 * The SDK's own sharding strategy with a terminal operation.
 *
 * The stock strategy cannot be stopped for good: `connect()` is not cancellable
 * while it asks Discord for the Gateway address and spawns shards when the
 * answer comes back, and a shard that lost its socket waits 500 ms and then dials
 * again, a wait a `destroy()` skips because the shard looks idle. Both open a
 * socket after the application gave the session up. `seal()` makes the strategy
 * refuse to spawn or connect from then on and takes `internalConnect` away from
 * every shard it ever created, so no pending recovery can dial.
 */
class SealableShardingStrategy extends SimpleShardingStrategy {
  readonly #spawned = new Set<WebSocketShard>();
  #sealed = false;

  override async spawn(shardIds: number[]): Promise<void> {
    if (this.#sealed) {
      return;
    }
    await super.spawn(shardIds);
    // The strategy keeps its shards private; it is the only place that creates them.
    const held: unknown = Reflect.get(this, 'shards');
    if (held instanceof Map) {
      for (const shard of held.values() as IterableIterator<WebSocketShard>) {
        this.#spawned.add(shard);
      }
    }
  }

  override async connect(): Promise<void> {
    if (this.#sealed) {
      return;
    }
    await super.connect();
  }

  seal(): void {
    this.#sealed = true;
    for (const shard of this.#spawned) {
      Reflect.defineProperty(shard, 'internalConnect', { value: async (): Promise<void> => undefined });
    }
  }
}

export function sdkGateway(
  rest: REST,
  token: string,
  createManager: NonNullable<DiscordSdkOptions['createManager']>,
): DiscordGateway {
  let listener: ((event: DiscordGatewayEvent) => void) | undefined;
  let manager: WebSocketManager | undefined;
  let strategy: SealableShardingStrategy | undefined;
  /** Set by `destroy` and never cleared: a destroyed session is never reopened. */
  let disposed = false;
  let retiring: Promise<void> | undefined;
  /** The error of a READY event this client could not read; fails the `connect` it answers. */
  let unreadableReady: DiscordPayloadError | undefined;
  /**
   * Destroys the SDK manager for good. The manager is kept until this has run,
   * and runs again whenever something of a disposed session shows up late (its
   * `connect()` settling, an event), so a socket the SDK opened behind the first
   * destroy is closed too. Concurrent calls share one destroy.
   */
  const retire = (target: WebSocketManager): Promise<void> => {
    strategy?.seal();
    if (retiring === undefined) {
      const run: Promise<void> = Promise.resolve()
        .then(() => target.destroy({ code: 1000, reason: 'closing' }))
        .finally(() => {
          if (retiring === run) {
            retiring = undefined;
          }
        });
      retiring = run;
    }
    return retiring;
  };
  /** The first, caller-requested destroy; asking again waits for the same one. */
  let destroying: Promise<void> | undefined;
  return {
    subscribe: (next) => {
      listener = next;
    },
    connect: async () => {
      if (disposed) {
        throw new Error('the Gateway session was closed before it opened');
      }
      // One shard on purpose. Discord recommends more only for very large bots, and
      // the connector treats the first READY and the next RESUMED as "the session
      // is back": with several shards one healthy shard would publish recovery for
      // all of them. A bot that outgrows one shard gets close code 4011 from
      // Discord, which stops the session as a configuration error.
      const created = createManager({
        token,
        intents: DISCORD_INTENTS,
        rest,
        shardCount: 1,
        buildStrategy: (owner) => {
          strategy = new SealableShardingStrategy(owner);
          return strategy;
        },
      });
      manager = created;
      // Events of a disposed session never reach the connection; they only prove
      // the SDK still has something running, so the manager is destroyed again.
      const emit = (event: DiscordGatewayEvent): void => {
        if (disposed) {
          void retire(created).catch(() => undefined);
          return;
        }
        listener?.(event);
      };
      created.on(WebSocketShardEvents.Ready, (data) => {
        try {
          const ready = parseReady(data);
          emit({ kind: 'ready', user: ready.user, applicationId: ready.applicationId });
        } catch (error) {
          // Without a readable identity there is no session to run; `connect`
          // fails with this once the SDK reports the handshake done.
          unreadableReady ??= error instanceof DiscordPayloadError ? error : new DiscordPayloadError('a READY event');
          emit({ kind: 'error', error: unreadableReady });
        }
      });
      created.on(WebSocketShardEvents.Resumed, () => emit({ kind: 'resumed' }));
      created.on(WebSocketShardEvents.Closed, (code) => emit({ kind: 'closed', code }));
      created.on(WebSocketShardEvents.Error, (error) => emit({ kind: 'error', error }));
      created.on(WebSocketShardEvents.SocketError, (error) => emit({ kind: 'error', error }));
      created.on(WebSocketShardEvents.Dispatch, (payload) => emit({ kind: 'dispatch', payload }));
      try {
        await created.connect();
      } finally {
        // A connect abandoned by `destroy` can settle long after it: whatever it
        // spawned in the meantime must not outlive the session.
        if (disposed) {
          await retire(created).catch(() => undefined);
        }
      }
      if (disposed) {
        throw new Error('the Gateway session was closed before it opened');
      }
      if (unreadableReady !== undefined) {
        throw unreadableReady;
      }
    },
    destroy: async () => {
      disposed = true;
      listener = undefined;
      const current = manager;
      if (current !== undefined) {
        destroying ??= retire(current);
        await destroying;
      }
    },
  };
}
