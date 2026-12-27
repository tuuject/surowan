import { AdminServer } from '../../../ingress/admin/index.ts';
import { ReplayError, ReplayRunner } from '../../../orchestration/replay/index.ts';
import { AdminQueryError } from '../../../store/admin-query/common.ts';
import type { ServeCore } from './serve-run.ts';
import type { ServeAssembly } from './serve-types.ts';
import { logEvent, type ServeContext } from './support.ts';
/** Starts the Admin panel when the config enables it; a no-op otherwise. */
export async function startAdminServer(session: ServeContext, assembly: ServeAssembly, core: ServeCore): Promise<void> {
  const { loaded, secrets, requestRestart, replayShutdown, state } = session;
  const {
    store,
    configStore,
    tasks,
    recurringAlarms,
    modelSwitcher,
    media,
    downloaders,
    modelGate,
    systemResources,
    playgroundAssets,
    playgroundStore,
    playgroundIngress,
    skillVisibleForHost,
    plugins,
    warnings,
    connections,
    mcpManager,
  } = assembly;
  const { runtime, startedScheduler, configReloader } = core;
  if (loaded.config.admin.enabled) {
    const replay = new ReplayRunner({
      store,
      configStore,
      secrets,
      systemResources,
      modelGate,
      shutdownSignal: replayShutdown.signal,
      toolDefinitions: (context, config) => runtime.sceneToolDefinitions(context, config),
      skillVisibility: (skill, target) => skillVisibleForHost(skill, target),
      imageLoader: async (mediaId, signal) => {
        const image = await media.prepareSceneImage(mediaId, signal);
        return { type: 'image', data: image.base64, mimeType: image.mime };
      },
      simulate: plugins.simulate,
    });
    const adminServer = new AdminServer({
      store,
      configStore,
      connections,
      scheduler: startedScheduler,
      tasks,
      recurringAlarms,
      modelSwitcher,
      configReloader,
      secrets,
      warnings,
      mcpServerStates: () => mcpManager.serverStates(),
      mcpServerTools: () => mcpManager.serverToolListings(),
      requestRestart,
      playground: {
        store,
        rooms: playgroundStore,
        ingress: playgroundIngress,
        assets: playgroundAssets,
      },
      mediaDownloaders: downloaders,
      pluginPanel: plugins.panel,
      shutdownSignal: replayShutdown.signal,
      replayPreflight: (id, selection) => asAdminError(() => replay.inspect(id, selection)),
      invocationPrompts: (id) => asAdminError(() => replay.prompts(id)),
      replayInvocation: (id, input, signal) => asAdminError(() => replay.run(id, input, signal)),
    });
    state.admin = adminServer;
    const listening = await adminServer.start();
    logEvent('admin_started', { host: listening.hostname, port: listening.port });
  }
}

/** Runs one replay operation so that its domain failures, thrown or rejected, answer as admin errors. */
function asAdminError<T>(operation: () => T): T {
  const translate = (error: unknown): never => {
    throw error instanceof ReplayError ? new AdminQueryError(error.code, error.message, error.status) : error;
  };
  try {
    const result = operation();
    return result instanceof Promise ? (result.catch(translate) as T) : result;
  } catch (error) {
    return translate(error);
  }
}

/**
 * Blocks until a signal, takeover or panel restart resolves the idle promise.
 * Long polling belongs to the connection manager, so there is never a bot loop
 * for this function to await: Telegram may be disabled, connecting or running
 * and the process stays alive for the panel and rooms either way.
 */
export async function runServeLoop(session: ServeContext, assembly: ServeAssembly): Promise<void> {
  const { loaded, idle } = session;
  const state = assembly.connections.get('telegram');
  const discordState = assembly.connections.get('discord');
  const identity = assembly.telegram.identity;
  logEvent('serve_started', {
    mode: state.status,
    ...(state.status === 'config_error' ? { reason: state.reason } : {}),
    bot_id: identity === undefined ? null : String(identity.id),
    discord_mode: discordState.status,
    ...(discordState.status === 'config_error' ? { discord_reason: discordState.reason } : {}),
    discord_bot_id: assembly.discord.identity?.id ?? null,
    config_hash: loaded.hash,
  });
  await idle;
}
