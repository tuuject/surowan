/**
 * The connection page of one IM host (`/api/telegram`, `/api/discord`): the live
 * connection state and the fields the panel owns in the host's section — its bot
 * token, the bucket timing, the global participation trigger keywords and whether
 * other bots' messages are processed.
 *
 * The state comes from the live connection registry, while the token answer,
 * the saved settings and the revision come from the file on disk — the panel
 * edits the file, so a hand-edited value must be visible before it is applied.
 * The running settings come from the published configuration. A plaintext token
 * travels only into the keychain; the response never contains it.
 *
 * Both hosts' pages are this one handler: the section name, the keychain entry
 * a fresh token is filed under and the schema each timing field is validated by
 * are the only things that differ. The single-field and combined write routes
 * share the same validation, edit builders and token plan, so there is one place
 * to get the keychain rollback and revision rules right.
 */

import { CONFIG_WRITE_STATUS, readConfigFile } from '../../admin-api/config-file.ts';
import { json, readJsonObject, redact, requiredRevision, revisionRequired } from '../../admin-api/http.ts';
import { type CallerClass, secretSourceOf } from '../../admin-api/secret-input.ts';
import type { FileConfig, RawConfig } from '../../platform/config/index.ts';
import type { ConfigApplyResult, ConfigController, ConfigEdit } from '../../platform/config/write.ts';
import type { ImConnectionRegistry } from '../../platform/im-connection.ts';
import { KeychainError } from '../../platform/keychain.ts';
import type { RuntimeConfigurationStore } from '../../platform/runtime-config.ts';
import type { SecretStore } from '../../platform/secrets.ts';
import { AdminQueryError } from '../../store/admin-query/common.ts';
import { connectionPatchEdits, parseConnectionPatchBody, processBotMessagesEdits } from './connection/patch.ts';
import { planTokenWrite } from './connection/token-write.ts';
import {
  type BucketTimingFields,
  bucketTimingEdits,
  bucketTimingValues,
  parseBucketTiming,
} from './connection-bucket.ts';
import { parseToken } from './connection-token.ts';
import { CONNECTION_PATCH_BODY_MAX_BYTES, PARTICIPATION_BODY_MAX_BYTES } from './http.ts';
import { keychainErrorStatus } from './keychain-error.ts';
import { globalTriggerKeywordsEdits, parseTriggerKeywordsBody } from './participation-keywords.ts';

export interface HostConnectionAdminDeps {
  readonly connections: Pick<ImConnectionRegistry, 'get'>;
  readonly configStore: Pick<RuntimeConfigurationStore, 'current'>;
  readonly configReloader: ConfigController | undefined;
  readonly secrets: SecretStore | undefined;
}

/** The hosts that have a connection page: those whose section holds a bot token. */
export type ConnectionSection = 'telegram' | 'discord';

/** What differs between the hosts' pages. */
export interface HostConnectionSpec {
  /** The section of the file, the route (`/api/<section>`) and the host's registry namespace. */
  readonly section: ConnectionSection;
  /** The host's name as the panel words it. */
  readonly label: 'Telegram' | 'Discord';
  /** The key of the response that says whether the section is in the file. */
  readonly sectionPresentKey: 'telegram_section_present' | 'discord_section_present';
  /** The name a fresh token's keychain entry is suggested under. */
  readonly keychainName: string;
  /** Each timing field's own configuration schema; only the window is required in the section. */
  readonly bucketFields: BucketTimingFields;
}

interface ConnectionViewSource {
  readonly file: FileConfig;
  /** The same file, resolved: a missing section reads as its defaults. */
  readonly saved: RawConfig;
  readonly active: RawConfig;
  readonly revision: string;
  readonly connections: Pick<ImConnectionRegistry, 'get'>;
}

/**
 * The panel-facing view. `token_configured` is a boolean for every caller;
 * a panel session additionally learns where the token comes from so the form
 * can show "provided by env var X" — the value itself never travels back.
 */
function connectionView(spec: HostConnectionSpec, source: ConnectionViewSource, withSource: boolean) {
  const section = source.file[spec.section];
  return {
    revision: source.revision,
    status: source.connections.get(spec.section),
    [spec.sectionPresentKey]: section !== undefined,
    token_configured: section?.token !== undefined,
    ...(withSource ? { token_source: secretSourceOf(section?.token) } : {}),
    bucket_timing: {
      saved: bucketTimingValues(source.saved[spec.section]),
      active: bucketTimingValues(source.active[spec.section]),
    },
    process_bot_messages: {
      saved: source.saved[spec.section].process_bot_messages,
      active: source.active[spec.section].process_bot_messages,
    },
    trigger_keywords: {
      saved: source.saved[spec.section].participation?.trigger_keywords ?? [],
      active: source.active[spec.section].participation?.trigger_keywords ?? [],
    },
  };
}

/** The only body a bot-message write accepts: `{ process_bot_messages: boolean }`. */
function parseBotMessages(body: Record<string, unknown>): boolean {
  const keys = Object.keys(body);
  if (keys.length !== 1 || typeof body.process_bot_messages !== 'boolean') {
    throw new AdminQueryError('invalid_body', 'Expected { process_bot_messages: boolean }');
  }
  return body.process_bot_messages;
}

export function createHostConnectionAdminHandler(spec: HostConnectionSpec, deps: HostConnectionAdminDeps) {
  const { connections, configStore, configReloader, secrets } = deps;
  const { section } = spec;
  const timingRoute = `${section}/bucket-timing`;
  const botMessagesRoute = `${section}/bot-messages`;
  const triggerKeywordsRoute = `${section}/trigger-keywords`;
  const tokenPath = [section, 'token'];
  const tokenName = `${section}.token`;

  const viewOf = async (file: Awaited<ReturnType<typeof readConfigFile>>, withSource: boolean) =>
    connectionView(
      spec,
      {
        file: file.loaded.fileConfig,
        saved: file.loaded.config,
        active: configStore.current().config,
        revision: file.revision,
        connections,
      },
      withSource,
    );

  /** Answers a write or reload result with the fresh view and its apply summary. */
  const respondWithResult = async (
    reloader: ConfigController,
    result: ConfigApplyResult,
    withSource: boolean,
    includeTokenPath = false,
    persisted = true,
  ): Promise<Response> => {
    if (!result.ok) {
      const persistedFailure = result.fileWritten && persisted;
      const message =
        persistedFailure && result.code !== 'publish_incomplete'
          ? `Connection settings were saved but not applied: ${result.message}`
          : result.message;
      return json(
        {
          error: result.code,
          message: redact(secrets, message),
          ...(persistedFailure ? { file_written: true } : {}),
        },
        CONFIG_WRITE_STATUS[result.code] ?? 409,
      );
    }
    return json({
      ...(await viewOf(await readConfigFile(reloader, secrets), withSource)),
      apply: {
        // A retried connection or an in-place token rotation changes no file
        // reference, so the configuration diff cannot report it.
        applied:
          includeTokenPath && !result.applied.includes(tokenName) ? [...result.applied, tokenName] : result.applied,
        restart_required: result.restartRequired,
        outside_serve: result.outsideServe,
      },
    });
  };

  const hasSecretWrite = (write: {
    readonly add?: Readonly<Record<string, string>>;
    readonly replace?: readonly unknown[];
  }): boolean => Object.keys(write.add ?? {}).length > 0 || (write.replace?.length ?? 0) > 0;

  /** Keychain failures answer like every other secret write; other errors keep the global handler. */
  const keychainFailure = async (error: unknown): Promise<Response> => {
    if (error instanceof KeychainError) {
      return json({ error: error.code, message: redact(secrets, error.message) }, keychainErrorStatus(error));
    }
    throw error;
  };

  /** Applies edits like every other configuration write and answers with the fresh view. */
  const writeAndRespond = async (
    reloader: ConfigController,
    edits: readonly ConfigEdit[],
    revision: string,
    withSource: boolean,
  ): Promise<Response> => {
    return await respondWithResult(reloader, await reloader.writeAndApply(edits, revision), withSource);
  };

  const conflictResponse = (): Response =>
    json({ error: 'config_conflict', message: 'The configuration file changed; reload before editing' }, 409);

  const writeToken = async (reloader: ConfigController, request: Request, caller: CallerClass): Promise<Response> => {
    const revision = requiredRevision(request);
    if (revision === null) {
      return revisionRequired();
    }
    const input = parseToken(await readJsonObject(request));
    const current = await readConfigFile(reloader, secrets);
    if (revision !== current.revision) {
      return conflictResponse();
    }
    const withSource = caller === 'session';
    try {
      const plan = await planTokenWrite({
        section,
        keychainName: spec.keychainName,
        tokenPath,
        tokenName,
        input,
        caller,
        currentFile: current.loaded.fileConfig,
        connections,
        reloader,
        secrets,
      });
      if (plan.idempotentClear) {
        // Idempotent clear: the token is already absent, and writing an
        // undefined value would fail as a no-op edit.
        return json({
          ...(await viewOf(current, withSource)),
          apply: { applied: [], restart_required: reloader.status().restartRequired, outside_serve: [] },
        });
      }
      // Clearing never touches the key jar, so a broken key.json must not
      // block disabling the bot; only a non-null token uses the secret path.
      const result =
        input === null
          ? await reloader.writeAndApply(plan.edits, revision)
          : await reloader.writeSecretsAndApply(
              plan.edits,
              plan.secretsWrite,
              revision,
              plan.retry ? { reconnect: section } : undefined,
            );
      const persisted = plan.edits.length > 0 || hasSecretWrite(plan.secretsWrite);
      return await respondWithResult(reloader, result, withSource, plan.retry, persisted);
    } catch (error) {
      return await keychainFailure(error);
    }
  };

  /**
   * Persists all requested connection settings in one revision-checked write,
   * then applies the saved configuration. Validation failures and revision
   * conflicts write nothing; an apply failure after the write leaves the
   * changes on disk and is reported as written-but-not-applied.
   */
  const writePatch = async (reloader: ConfigController, request: Request, caller: CallerClass): Promise<Response> => {
    const revision = requiredRevision(request);
    if (revision === null) {
      return revisionRequired();
    }
    const parsed = parseConnectionPatchBody(
      section,
      spec.bucketFields,
      await readJsonObject(request, CONNECTION_PATCH_BODY_MAX_BYTES),
    );
    const current = await readConfigFile(reloader, secrets);
    if (revision !== current.revision) {
      return conflictResponse();
    }
    const withSource = caller === 'session';
    try {
      const tokenPlan =
        parsed.token === undefined
          ? undefined
          : await planTokenWrite({
              section,
              keychainName: spec.keychainName,
              tokenPath,
              tokenName,
              input: parsed.token.input,
              caller,
              currentFile: current.loaded.fileConfig,
              connections,
              reloader,
              secrets,
            });
      const edits: ConfigEdit[] = [
        ...(tokenPlan?.edits ?? []),
        ...connectionPatchEdits({
          section,
          fields: spec.bucketFields,
          file: current.loaded.fileConfig,
          config: current.loaded.config,
          parsed,
        }),
      ];
      const hasSecretChanges = tokenPlan !== undefined && hasSecretWrite(tokenPlan.secretsWrite);
      const retry = tokenPlan?.retry === true;
      if (edits.length === 0 && !hasSecretChanges && !retry) {
        // A no-op still needs the locked revision check: another writer may
        // have moved the file while the token plan read the keychain.
        let latestRevision: string;
        try {
          latestRevision = await reloader.revision();
        } catch (error) {
          if (error instanceof AdminQueryError) {
            throw error;
          }
          throw new AdminQueryError('config_invalid', redact(secrets, error), 422);
        }
        if (revision !== latestRevision) {
          return conflictResponse();
        }
        return json({
          ...(await viewOf(current, withSource)),
          apply: { applied: [], restart_required: reloader.status().restartRequired, outside_serve: [] },
        });
      }
      const usesSecretPath = parsed.token !== undefined && parsed.token.input !== null;
      const result = usesSecretPath
        ? await reloader.writeSecretsAndApply(
            edits,
            tokenPlan?.secretsWrite ?? {},
            revision,
            retry ? { reconnect: section } : undefined,
          )
        : await reloader.writeAndApply(edits, revision);
      return await respondWithResult(
        reloader,
        result,
        withSource,
        retry || hasSecretChanges,
        edits.length > 0 || hasSecretChanges,
      );
    } catch (error) {
      return await keychainFailure(error);
    }
  };

  /**
   * Saves the bucket timing. The fields are hot: the next batch opens with
   * them, while a batch already collecting keeps the timing it opened with.
   */
  const writeBucketTiming = async (reloader: ConfigController, request: Request): Promise<Response> => {
    const revision = requiredRevision(request);
    if (revision === null) {
      return revisionRequired();
    }
    const values = parseBucketTiming(section, spec.bucketFields, await readJsonObject(request));
    const current = await readConfigFile(reloader, secrets);
    if (revision !== current.revision) {
      return conflictResponse();
    }
    const edits = bucketTimingEdits(section, spec.bucketFields, current.loaded.fileConfig[section], values);
    if (edits.length === 0) {
      return json({
        ...(await viewOf(current, false)),
        apply: { applied: [], restart_required: [], outside_serve: [] },
      });
    }
    return await writeAndRespond(reloader, edits, revision, false);
  };

  /**
   * Saves whether other bots' messages are processed. The field is hot: intake
   * reads it per message, and the publish stops every running invocation of
   * this host, so none keeps answering under the previous policy. A value the
   * file already resolves to writes nothing and stops nothing.
   */
  const writeBotMessages = async (reloader: ConfigController, request: Request): Promise<Response> => {
    const revision = requiredRevision(request);
    if (revision === null) {
      return revisionRequired();
    }
    const enabled = parseBotMessages(await readJsonObject(request));
    const current = await readConfigFile(reloader, secrets);
    if (revision !== current.revision) {
      return conflictResponse();
    }
    const edits = processBotMessagesEdits(section, current.loaded.config, enabled);
    if (edits.length === 0) {
      return json({
        ...(await viewOf(current, false)),
        apply: { applied: [], restart_required: [], outside_serve: [] },
      });
    }
    return await writeAndRespond(reloader, edits, revision, false);
  };

  /**
   * Saves the global trigger keywords. The field is hot: ParticipationRegistry
   * recompiles on the next rule lookup and proactive sampling / the entry gate
   * see the new keywords immediately. Only the keyword field is written; an
   * unchanged value writes nothing.
   */
  const writeTriggerKeywords = async (reloader: ConfigController, request: Request): Promise<Response> => {
    const revision = requiredRevision(request);
    if (revision === null) {
      return revisionRequired();
    }
    const keywords = parseTriggerKeywordsBody(await readJsonObject(request, PARTICIPATION_BODY_MAX_BYTES));
    const current = await readConfigFile(reloader, secrets);
    if (revision !== current.revision) {
      return conflictResponse();
    }
    const edits = globalTriggerKeywordsEdits(section, current.loaded.fileConfig, keywords);
    if (edits.length === 0) {
      // A value the file already holds writes and reloads nothing; the view
      // still reports saved and active honestly, and apply mirrors the reloader.
      return json({
        ...(await viewOf(current, false)),
        apply: { applied: [], restart_required: reloader.status().restartRequired, outside_serve: [] },
      });
    }
    return await writeAndRespond(reloader, edits, revision, false);
  };

  return {
    async handle(request: Request, segments: readonly string[], caller: CallerClass): Promise<Response | undefined> {
      const route = segments.join('/');
      if (route !== section && route !== timingRoute && route !== botMessagesRoute && route !== triggerKeywordsRoute) {
        return undefined;
      }
      const reloader = configReloader;
      if (reloader === undefined) {
        return json({ error: 'config_reload_unavailable', message: 'Configuration reloading is not wired' }, 503);
      }
      if (route === timingRoute) {
        return request.method === 'PUT'
          ? await writeBucketTiming(reloader, request)
          : json({ error: 'method_not_allowed', message: 'Unsupported bucket timing operation' }, 405);
      }
      if (route === botMessagesRoute) {
        return request.method === 'PUT'
          ? await writeBotMessages(reloader, request)
          : json({ error: 'method_not_allowed', message: 'Unsupported bot message operation' }, 405);
      }
      if (route === triggerKeywordsRoute) {
        return request.method === 'PUT'
          ? await writeTriggerKeywords(reloader, request)
          : json({ error: 'method_not_allowed', message: 'Unsupported trigger keyword operation' }, 405);
      }
      if (request.method === 'GET') {
        return json(await viewOf(await readConfigFile(reloader, secrets), caller === 'session'));
      }
      if (request.method === 'PUT') {
        return await writeToken(reloader, request, caller);
      }
      if (request.method === 'PATCH') {
        return await writePatch(reloader, request, caller);
      }
      return json({ error: 'method_not_allowed', message: `Unsupported ${spec.label} operation` }, 405);
    },
  };
}
