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

import { GatewayDispatchEvents } from 'discord-api-types/v10';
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
  /** How long a first session may take to identify before it counts as a network failure. */
  readonly connectTimeoutMs: number;
  /** How long a session may take to close before the stop moves on. */
  readonly stopTimeoutMs: number;
  readonly hooks: () => DiscordConnectionHooks | undefined;
  /** Publishes a registry state; the manager deduplicates unchanged ones. */
  readonly publish: (state: ImConnectionState) => void;
  /**
   * Discord closed a live session with a code that says the configuration is
   * wrong. The manager must run the stop pass, not just record the state; the
   * connector still owns the instance.
   */
  readonly onSessionRejected: (reason: ImConnectionConfigError) => void;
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

  /** One full connect attempt: the token check, then the Gateway session. */
  async connect(token: string, signal: AbortSignal): Promise<ConnectOutcome> {
    const link = this.#options.createLink(token);
    try {
      // The cheapest authoritative answer to "does this token work": a rejected
      // token is a configuration state at once, and an unreachable Discord a
      // network failure, without waiting for a Gateway handshake to say so.
      await link.transport.getCurrentUser(signal);
    } catch (error) {
      await this.#closeGateway(link);
      if (signal.aborted) {
        return { kind: 'aborted' };
      }
      return this.#failedAttempt('getCurrentUser', error);
    }
    if (signal.aborted) {
      await this.#closeGateway(link);
      return { kind: 'aborted' };
    }
    const session = await this.#openSession(link, token, signal);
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
        void this.#registerCommands(session.instance, signal);
        return { kind: 'connected' };
      case 'rejected':
        await this.#closeGateway(link);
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
        return this.#failedAttempt('gatewayConnect', new Error('the Gateway session did not identify in time'));
      case 'failed':
        await this.#closeGateway(link);
        return this.#failedAttempt('gatewayConnect', session.error);
    }
  }

  /**
   * Registers the slash commands under this connection's application. Every new
   * connection does it, so a token that belongs to another application gets the
   * commands too; the list replaces whatever the application had.
   */
  async #registerCommands(instance: RunningDiscord, signal: AbortSignal): Promise<void> {
    const commands = discordCommandDefinitions();
    try {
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
    await this.#closeGateway(instance.link);
    if (this.#options.holder.current?.transport === instance.link.transport) {
      this.#options.holder.set(undefined);
    }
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
      await this.#closeGateway(instance.link);
    }
    this.#options.holder.set(undefined);
  }

  /**
   * Opens the Gateway session and resolves when it identifies, is rejected,
   * fails, times out or is abandoned. The instance is installed inside the
   * `ready` handler itself, so no event that follows `READY` can arrive before
   * there is somewhere to deliver it.
   */
  #openSession(link: DiscordLink, token: string, signal: AbortSignal): Promise<SessionResult> {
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
      const timer = setTimeout(() => settle({ kind: 'timeout' }), this.#options.connectTimeoutMs);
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
    const instance: RunningDiscord = {
      token,
      me,
      link,
      events: hooks?.createEvents(me) ?? {
        messageCreate: () => undefined,
        messageUpdate: () => undefined,
        interactionCreate: () => undefined,
      },
      channels: new DiscordChannelDirectory(this.#options.store, this.#options.configStore),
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
        if (event.payload.t === GatewayDispatchEvents.GuildCreate) {
          try {
            instance.channels.recordGuild(event.payload.d);
          } catch (error) {
            this.#log('discord_channels_failed', error);
          }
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
      this.#options.onSessionRejected(reason);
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
