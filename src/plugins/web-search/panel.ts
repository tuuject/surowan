import type { ConfigController, SecretWrite } from '../../platform/config/write.ts';
import { CONFIG_WRITE_STATUS, readConfigFile } from '../../admin-api/config-file.ts';
import { json, readJsonObject, requiredRevision, revisionRequired } from '../../admin-api/http.ts';
import { parseSearchConfigBody, searchConfigEdits, searchConfigView } from './settings.ts';
import type { PanelHandler, PanelHost, PanelRoutes } from '../panel.ts';
import { WEB_SEARCH_PROVIDERS } from './extension.ts';

/** A form with up to 32 engines, each with a note and an endpoint. */
const SEARCH_BODY_MAX_BYTES = 64 * 1024;

/**
 * `/api/search/config` — the web-search settings page's read and write surface.
 *
 * The write is an ordinary panel configuration write: an `If-Match` revision,
 * the same file-and-apply path as every other editor, and new credentials only
 * as keychain entries. Nothing is reclaimed on the way out; an entry a removed
 * engine no longer references waits for an explicit purge.
 */
export const webSearchPanel: PanelRoutes = { root: 'search', create: createSearchHandler };

function createSearchHandler(host: PanelHost): PanelHandler {
  // The panel never invents a provider: these are the ones the loaded plugins registered.
  const searchProviders = host.extensions(WEB_SEARCH_PROVIDERS).map((provider) => provider.rule);
  const searchConfigViewOf = async (reloader: ConfigController, withSources: boolean): Promise<Response> => {
    const { loaded, revision } = await readConfigFile(reloader, host.secrets);
    return json(
      searchConfigView(loaded.fileConfig, host.configStore.current().config, revision, searchProviders, withSources),
    );
  };

  return async ({ request, segments, caller }) => {
    if (segments.join('/') !== 'search/config') {
      return json({ error: 'not_found', message: 'Unknown search route' }, 404);
    }
    const reloader = host.configReloader;
    if (reloader === undefined) {
      return json({ error: 'config_reload_unavailable', message: 'Configuration reloading is not wired' }, 503);
    }
    const withSources = caller === 'session';
    if (request.method === 'GET') {
      return await searchConfigViewOf(reloader, withSources);
    }
    if (request.method !== 'PUT') {
      return json({ error: 'method_not_allowed', message: 'Use GET or PUT for search settings' }, 405);
    }
    const revision = requiredRevision(request);
    if (revision === null) {
      return revisionRequired();
    }
    if (revision !== (await reloader.revision())) {
      return json({ error: 'config_conflict', message: '配置已变化，请重新加载后保存' }, 409);
    }
    let body: Record<string, unknown>;
    try {
      body = await readJsonObject(request, SEARCH_BODY_MAX_BYTES);
    } catch (error) {
      return json({ error: 'invalid_body', message: errorMessage(error) }, 400);
    }
    const persisted = await reloader.readPersisted();
    const snapshot = await reloader.keychainSnapshot();
    const parsed = parseSearchConfigBody(
      body,
      persisted.fileConfig.web_search,
      caller,
      {
        entries: new Set(snapshot.entries.map((entry) => entry.name)),
        usage: snapshot.usage.file ?? {},
      },
      searchProviders,
    );
    for (const plaintext of Object.values(parsed.keys)) {
      host.secrets?.remember(plaintext);
    }
    const secretsWrite: SecretWrite = {
      ...(Object.keys(parsed.repairs).length > 0 ? { add: parsed.repairs } : {}),
      ...(parsed.replacements.length > 0 ? { replace: parsed.replacements } : {}),
    };
    // One lock hold: revision check, exclusive-use re-check, keychain write
    // (with rollback), file edit, apply.
    const result = await reloader.writeSecretsAndApply(searchConfigEdits(parsed), secretsWrite, revision);
    if (!result.ok) {
      const message = result.fileWritten
        ? `config.jsonc was updated but not applied: ${result.message}`
        : result.message;
      return json({ error: result.code, message }, CONFIG_WRITE_STATUS[result.code] ?? 409);
    }
    // Read back through readConfigFile so the returned revision describes
    // the very file shown; a write slipping in between answers 409 instead
    // of pairing old engines with a newer revision the client would reuse.
    const { loaded, revision: nextRevision } = await readConfigFile(reloader, host.secrets);
    return json({
      ...searchConfigView(
        loaded.fileConfig,
        host.configStore.current().config,
        nextRevision,
        searchProviders,
        withSources,
      ),
      apply: { applied: result.applied, restart_required: result.restartRequired },
    });
  };
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
