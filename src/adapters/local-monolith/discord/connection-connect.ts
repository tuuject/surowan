/**
 * Bringing one Discord instance up, and taking one down.
 *
 * This is the half of the connection that knows Discord's wire: the token check,
 * the Gateway session, its close codes and the events it delivers. The manager
 * above owns *when* an instance exists; this module owns what exists while it
 * does, and never decides a connection state on its own — it reports every
 * outcome through `publish`.
 *
 * Reconnecting a dropped session is the SDK's job (it resumes or re-identifies
 * by itself); this module only maps what the SDK reports onto connection
 * states. The manager's own backoff retry therefore applies to the first
 * connection alone.
 */

import { GatewayDispatchEvents, type GatewayDispatchPayload } from 'discord-api-types/v10';
import type { ImConnectionConfigError, ImConnectionState } from '../../../platform/im-connection.ts';
import type { RuntimeConfigurationStore } from '../../../platform/runtime-config.ts';
import type { SecretStore } from '../../../platform/secrets.ts';
import type { BusinessStore } from '../../../store/store.ts';
import { logEvent } from '../runtime/support.ts';
import { DiscordChannelDirectory } from './channels.ts';
import { discordCommandDefinitions } from './command-registry.ts';
import { type DiscordConnectionHooks, messageOf, type RunningDiscord, waitFor } from './connection-support.ts';
import { routeDiscordEvent } from './events.ts';
import { discordConfigFailure, discordRetryDelayMs, gatewayConfigFailure } from './failures.ts';
import { type DiscordIdentity, identityOf } from './identity.ts';
import type { DiscordInstanceHolder } from './instance.ts';
import { DiscordPayloadError } from './payloads.ts';
import type { DiscordGatewayEvent, DiscordLink, DiscordLinkFactory } from './transport.ts';

export type ConnectOutcome =
  | { readonly kind: 'connected' }
  /** Discord said this token cannot run here; the state is already published. */
  | { readonly kind: 'config' }
  /** A newer request or a shutdown cancelled the attempt. */
  | { readonly kind: 'aborted' }
  /** The attempt could not reach Discord; the caller retries with a backoff. */
  | { readonly kind: 'network'; readonly retryAfterMs?: number };

export interface DiscordConnectorOptions {
  readonly store: BusinessStore;
  readonly configStore: RuntimeConfigurationStore;
  readonly secrets: SecretStore;
  readonly holder: DiscordInstanceHolder;
  /** Builds the REST and Gateway halves for a token; tests substitute it. */
  readonly createLink: DiscordLinkFactory;
  readonly now: () => Date;
  /** How long a whole first attempt (token check and Gateway identify) may take before it counts as a network failure. */
  readonly connectTimeoutMs: number;
  /** How long a session may take to close before the stop moves on. */
  readonly stopTimeoutMs: number;
  readonly hooks: () => DiscordConnectionHooks | undefined;
  /** Publishes a registry state; the manager deduplicates unchanged ones. */
  readonly publish: (state: ImConnectionState) => void;
  /**
   * Discord closed a live session with a code that says the configuration is
   * wrong. The manager must run the stop pass, not just record the state; the
   * connector still owns the instance. The instance says which session it was:
   * the manager may already have moved on to another one.
   */
  readonly onSessionRejected: (instance: RunningDiscord, reason: ImConnectionConfigError) => void;
  /** Reports the instance that is now (or no longer) the live one. */
  readonly adopt: (instance: RunningDiscord | undefined) => void;
  /** Whether this instance is still the manager's current one. */
  readonly isCurrent: (instance: RunningDiscord) => boolean;
}

/** How the first session of an attempt ended. */
type SessionResult =
  | { readonly kind: 'ready'; readonly instance: RunningDiscord }
  | { readonly kind: 'rejected'; readonly reason: ImConnectionConfigError }
  | { readonly kind: 'failed'; readonly error: unknown }
  | { readonly kind: 'timeout' }
  | { readonly kind: 'aborted' };

export class DiscordConnector {
  readonly #options: DiscordConnectorOptions;
  #instance: RunningDiscord | undefined;

  constructor(options: DiscordConnectorOptions) {
    this.#options = options;
  }

  /** The channel directory of the live instance, if there is one. */
  get channels(): DiscordChannelDirectory | undefined {
    return this.#instance?.channels;
  }

  /**
   * One full connect attempt: the token check, then the Gateway session. The
   * whole attempt shares one deadline (`connectTimeoutMs`, started before the
   * token check), so a REST call that hangs cannot stretch it; running out of
   * it is a network failure the caller retries, while an abort of `signal` is an
   * operator's newer request and ends the attempt without a trace.
   */
  async connect(token: string, signal: AbortSignal): Promise<ConnectOutcome> {
    const link = this.#options.createLink(token);
    const startedAt = Date.now();
    const deadline = AbortSignal.timeout(this.#options.connectTimeoutMs);
    try {
      // The cheapest authoritative answer to "does this token work": a rejected
      // token is a configuration state at once, and an unreachable Discord a
      // network failure, without waiting for a Gateway handshake to say so.
      await link.transport.getCurrentUser(AbortSignal.any([signal, deadline]));
    } catch (error) {
      await this.#closeGateway(link);
      if (signal.aborted) {
        return { kind: 'aborted' };
      }
      const late = deadline.aborted && discordConfigFailure(error) === undefined;
      return this.#failedAttempt('getCurrentUser', late ? new Error('the token check did not finish in time') : error);
    }
    if (signal.aborted) {
      await this.#closeGateway(link);
      return { kind: 'aborted' };
    }
    const remainingMs = Math.max(0, this.#options.connectTimeoutMs - (Date.now() - startedAt));
    const session = await this.#openSession(link, token, signal, remainingMs);
    switch (session.kind) {
      case 'ready':
        // An abort that landed between identification and here still wins: a
        // newer request does not want this instance.
        if (signal.aborted) {
          await this.abandon(session.instance);
          return { kind: 'aborted' };
        }
        this.#options.publish({
          status: 'connected',
          bot: identityOf(session.instance.me),
          since: this.#options.now().toISOString(),
        });
        logEvent('discord_connected', { bot_id: session.instance.me.id });
        // Best-effort and in the background: the connection is usable without
        // the menu, and a slow or refused registration must not hold it.
        void this.#registerCommands(session.instance);
        return { kind: 'connected' };
      case 'rejected':
        await this.#closeGateway(link);
        // Closing the session takes time, and a newer request may have connected
        // meanwhile: this attempt's verdict is no longer anyone's state.
        if (signal.aborted) {
          return { kind: 'aborted' };
        }
        this.#options.publish({
          status: 'config_error',
          reason: session.reason,
          since: this.#options.now().toISOString(),
        });
        logEvent('discord_config_error', { reason: session.reason });
        return { kind: 'config' };
      case 'aborted':
        await this.#closeGateway(link);
        return { kind: 'aborted' };
      case 'timeout':
        await this.#closeGateway(link);
        if (signal.aborted) {
          return { kind: 'aborted' };
        }
        return this.#failedAttempt('gatewayConnect', new Error('the Gateway session did not identify in time'));
      case 'failed':
        await this.#closeGateway(link);
        if (signal.aborted) {
          return { kind: 'aborted' };
        }
        return this.#failedAttempt('gatewayConnect', session.error);
    }
  }

  /**
   * Registers the slash commands under this connection's application. Every new
   * connection does it, so a token that belongs to another application gets the
   * commands too; the list replaces whatever the application had.
   */
  async #registerCommands(instance: RunningDiscord): Promise<void> {
    const { signal } = instance.lifetime;
    try {
      // Building the list is part of the best-effort step: a definition that cannot
      // be built must not escape as an unhandled rejection of a background task.
      const commands = discordCommandDefinitions();
      await instance.link.transport.registerCommands(instance.me.applicationId, commands, signal);
      logEvent('discord_commands_registered', { commands: commands.map((command) => command.name).join(',') });
    } catch (error) {
      if (!signal.aborted) {
        this.#log('discord_commands_register_failed', error);
      }
    }
  }

  /**
   * Closes the session and drops the identity a caller can resolve — each only
   * while it still belongs to this instance. A superseded attempt (the
   * manager's retry loop is not serialized with a newer request) may reach here
   * after the replacement is live, and must not tear it down.
   */
  async stop(instance: RunningDiscord): Promise<void> {
    if (this.#instance === instance) {
      this.#adopt(undefined);
    }
    // What this instance started and has not begun must not begin now.
    instance.lifetime.abort();
    // Before the session is asked to close, not after: closing can take a
    // while, and a send waiting out a rate limit resumes against whatever the
    // holder offers. The old REST client (and its token) must already be gone.
    this.#fence(instance);
    await this.#closeGateway(instance.link);
    this.#fence(instance);
    await this.#drainCommands(instance);
  }

  /** Cleans a half-built instance that was never announced as connected. */
  async abandon(instance: RunningDiscord): Promise<void> {
    instance.stopped = true;
    await this.stop(instance);
  }

  /** Stops whatever instance is live without invalidating stored work. */
  async shutdown(): Promise<void> {
    const instance = this.#instance;
    this.#instance = undefined;
    if (instance !== undefined) {
      instance.stopped = true;
      instance.lifetime.abort();
    }
    // Same order as a stop: nothing may publish through this process's REST
    // client while the Gateway takes its time to close.
    this.#options.holder.set(undefined);
    if (instance !== undefined) {
      await this.#closeGateway(instance.link);
      await this.#drainCommands(instance);
    }
  }

  /**
   * Waits for the commands this instance acknowledged and has not finished
   * (bounded like every other part of a stop): they write to the store, which a
   * shutdown is about to close.
   */
  async #drainCommands(instance: RunningDiscord): Promise<void> {
    const settled = instance.events.settled?.();
    if (settled === undefined) {
      return;
    }
    await Promise.race([settled.catch(() => undefined), waitFor(this.#options.stopTimeoutMs)]);
  }

  /** Takes this instance's REST client out of the holder, if it is still the one in it. */
  #fence(instance: RunningDiscord): void {
    if (this.#options.holder.current?.transport === instance.link.transport) {
      this.#options.holder.set(undefined);
    }
  }

  /**
   * Opens the Gateway session and resolves when it identifies, is rejected,
   * fails, times out or is abandoned. The instance is installed inside the
   * `ready` handler itself, so no event that follows `READY` can arrive before
   * there is somewhere to deliver it.
   */
  #openSession(link: DiscordLink, token: string, signal: AbortSignal, timeoutMs: number): Promise<SessionResult> {
    return new Promise<SessionResult>((resolve) => {
      let running: RunningDiscord | undefined;
      let settled = false;
      const settle = (result: SessionResult): void => {
        if (settled) {
          return;
        }
        settled = true;
        clearTimeout(timer);
        signal.removeEventListener('abort', onAbort);
        resolve(result);
      };
      const onAbort = (): void => settle({ kind: 'aborted' });
      const timer = setTimeout(() => settle({ kind: 'timeout' }), timeoutMs);
      timer.unref?.();
      signal.addEventListener('abort', onAbort, { once: true });
      link.gateway.subscribe((event) => {
        if (running !== undefined) {
          this.#onSessionEvent(running, event);
          return;
        }
        if (settled) {
          return;
        }
        if (event.kind === 'ready') {
          running = this.#install(link, token, {
            id: event.user.id,
            username: event.user.username,
            applicationId: event.applicationId,
          });
          settle({ kind: 'ready', instance: running });
        } else if (event.kind === 'closed') {
          const reason = gatewayConfigFailure(event.code);
          if (reason !== undefined) {
            settle({ kind: 'rejected', reason });
          }
        } else if (event.kind === 'error') {
          this.#log('discord_gateway_error', event.error);
        }
      });
      link.gateway.connect().then(
        () => undefined,
        (error: unknown) => {
          const reason = discordConfigFailure(error);
          settle(reason === undefined ? { kind: 'failed', error } : { kind: 'rejected', reason });
        },
      );
    });
  }

  /** Makes the identified session the live instance; `me` is what `READY` said about the bot. */
  #install(link: DiscordLink, token: string, me: DiscordIdentity): RunningDiscord {
    const hooks = this.#options.hooks();
    const channels = new DiscordChannelDirectory(this.#options.store, this.#options.configStore);
    const lifetime = new AbortController();
    const instance: RunningDiscord = {
      token,
      me,
      link,
      events: hooks?.createEvents(me, channels, lifetime.signal) ?? {
        messageCreate: () => undefined,
        messageUpdate: () => undefined,
        interactionCreate: () => undefined,
      },
      channels,
      lifetime,
      queue: Promise.resolve(),
      stopped: false,
      networkError: false,
    };
    this.#adopt(instance);
    this.#options.holder.set({ transport: link.transport, token, me });
    return instance;
  }

  #onSessionEvent(instance: RunningDiscord, event: DiscordGatewayEvent): void {
    if (instance.stopped || !this.#options.isCurrent(instance)) {
      return;
    }
    switch (event.kind) {
      case 'ready':
        // A fresh READY is a new session on Discord's side: what the previous one
        // said about guilds and channels is gone, and the listings follow.
        instance.channels.reset();
        this.#healed(instance);
        // The same session re-identified (the SDK does it on its own): a
        // registration that failed the first time gets another chance.
        void this.#registerCommands(instance);
        return;
      case 'resumed':
        this.#healed(instance);
        return;
      case 'closed':
        this.#closed(instance, event.code);
        return;
      case 'error':
        this.#log('discord_gateway_error', event.error);
        return;
      case 'dispatch':
        if (this.#recordChannelEvent(instance, event.payload)) {
          return;
        }
        // One event at a time and in order; a failed event is not a reason to
        // drop the connection.
        instance.queue = instance.queue
          .then(async () => {
            if (instance.stopped || !this.#options.isCurrent(instance)) {
              return;
            }
            const payload = event.payload;
            await routeDiscordEvent(payload, instance.events);
          })
          .catch((error: unknown) => this.#log('discord_event_failed', error));
        return;
    }
  }

  /**
   * Feeds the events that describe guilds and channels to the instance's
   * directory, in line (they are cheap and the ingestion queue must not hold
   * them back). Returns whether the event was one of them. A payload that does
   * not have the expected shape is skipped with a log line that names the event
   * and nothing of its content.
   */
  #recordChannelEvent(instance: RunningDiscord, payload: GatewayDispatchPayload): boolean {
    const record = (work: () => void): boolean => {
      try {
        work();
      } catch (error) {
        if (error instanceof DiscordPayloadError) {
          logEvent('discord_payload_ignored', { dispatch: String(payload.t) });
        } else {
          this.#log('discord_channels_failed', error);
        }
      }
      return true;
    };
    switch (payload.t) {
      case GatewayDispatchEvents.GuildCreate:
        return record(() => {
          const { dropped } = instance.channels.recordGuild(payload.d);
          if (dropped > 0) {
            logEvent('discord_payload_ignored', { dispatch: 'GUILD_CREATE', channels: dropped });
          }
        });
      case GatewayDispatchEvents.GuildDelete:
        return record(() => instance.channels.removeGuild(payload.d));
      case GatewayDispatchEvents.ChannelCreate:
      case GatewayDispatchEvents.ChannelUpdate:
        return record(() => instance.channels.recordChannel(payload.d));
      case GatewayDispatchEvents.ChannelDelete:
        return record(() => instance.channels.removeChannel(payload.d));
      default:
        return false;
    }
  }

  #healed(instance: RunningDiscord): void {
    if (!instance.networkError) {
      return;
    }
    instance.networkError = false;
    this.#options.publish({
      status: 'connected',
      bot: identityOf(instance.me),
      since: this.#options.now().toISOString(),
    });
    logEvent('discord_reconnected', { bot_id: instance.me.id });
  }

  #closed(instance: RunningDiscord, code: number): void {
    const reason = gatewayConfigFailure(code);
    if (reason !== undefined) {
      // The SDK has already stopped reconnecting; the manager's stop pass takes
      // over from here, so recording the state twice would race it.
      logEvent('discord_session_rejected', { code, reason });
      this.#options.onSessionRejected(instance, reason);
      return;
    }
    if (instance.networkError) {
      return;
    }
    instance.networkError = true;
    this.#options.publish({
      status: 'network_error',
      bot: identityOf(instance.me),
      since: this.#options.now().toISOString(),
    });
    logEvent('discord_network_error', { code });
  }

  #failedAttempt(method: string, error: unknown): ConnectOutcome {
    const reason = discordConfigFailure(error);
    if (reason !== undefined) {
      this.#options.publish({ status: 'config_error', reason, since: this.#options.now().toISOString() });
      logEvent('discord_config_error', { reason });
      return { kind: 'config' };
    }
    this.#options.publish({ status: 'network_error', since: this.#options.now().toISOString() });
    logEvent('discord_connection_failed', { method, error: this.#options.secrets.redact(messageOf(error)) });
    const retryAfterMs = discordRetryDelayMs(error);
    return { kind: 'network', ...(retryAfterMs === undefined ? {} : { retryAfterMs }) };
  }

  /** Destroys a session without letting a hanging close hold the manager. */
  async #closeGateway(link: DiscordLink): Promise<void> {
    try {
      await Promise.race([link.gateway.destroy(), waitFor(this.#options.stopTimeoutMs)]);
    } catch (error) {
      this.#log('discord_gateway_close_failed', error);
    }
  }

  #adopt(instance: RunningDiscord | undefined): void {
    this.#instance = instance;
    this.#options.adopt(instance);
  }

  #log(event: string, error: unknown): void {
    logEvent(event, { error: this.#options.secrets.redact(messageOf(error)) });
  }
}
