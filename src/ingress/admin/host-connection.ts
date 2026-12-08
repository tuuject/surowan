/**
 * The connection page of one IM host (`/api/telegram`, `/api/discord`): the live
 * connection state and the fields the panel owns in the host's section — its bot
 * token, the bucket timing and whether other bots' messages are processed.
 *
 * The state comes from the live connection registry, while the token answer,
 * the saved settings and the revision come from the file on disk — the panel
 * edits the file, so a hand-edited value must be visible before it is applied.
 * The running settings come from the published configuration. A plaintext token
 * travels only into the keychain; the response never contains it.
 *
 * Both hosts' pages are this one handler: the section name, the keychain entry
 * a fresh token is filed under and the schema each timing field is validated by
 * are the only things that differ. A second copy of the write path would be a
 * second place to get the keychain rollback and revision rules wrong.
 */
import type Compile from 'typebox/compile';
import type { FileConfig, RawConfig, SecretRef } from '../../platform/config/index.ts';
import type { ConfigController, ConfigEdit, SecretWrite } from '../../platform/config/write.ts';
import { secretEdit } from '../../platform/config/write.ts';
import type { ImConnectionRegistry } from '../../platform/im-connection.ts';
import { KEYCHAIN_NAME_PATTERN, KeychainError } from '../../platform/keychain.ts';
import type { RuntimeConfigurationStore } from '../../platform/runtime-config.ts';
import type { SecretStore } from '../../platform/secrets.ts';
import { AdminQueryError } from './audit/shared.ts';
import { CONFIG_WRITE_STATUS, readConfigFile } from './config-file.ts';
import { json, readJsonObject, redact, requiredRevision, revisionRequired } from './http.ts';
import { keychainErrorStatus } from './keychain-error.ts';
import {
  type CallerClass,
  resolveSecretInput,
  SecretAllocator,
  type SecretInput,
  sameSecretRef,
  secretSourceOf,
} from './secret-input.ts';

export interface HostConnectionAdminDeps {
  readonly connections: Pick<ImConnectionRegistry, 'get'>;
  readonly configStore: Pick<RuntimeConfigurationStore, 'current'>;
  readonly configReloader: ConfigController | undefined;
  readonly secrets: SecretStore | undefined;
}

/** The hosts that have a connection page: those whose section holds a bot token. */
export type ConnectionSection = 'telegram' | 'discord';

type BucketTimingField = 'bucket_window_seconds' | 'bucket_max_seconds' | 'bucket_bump_seconds';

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
  readonly bucketFields: Readonly<
    Record<BucketTimingField, { readonly validator: ReturnType<typeof Compile>; readonly absent?: number }>
  >;
}

type BucketTimingSource = Pick<RawConfig['telegram'], BucketTimingField>;

/**
 * The three `<section>.bucket_*` fields as the panel edits them. An absent
 * ceiling is `null` — it follows the window, whatever the window becomes —
 * and an absent bump is the `0` it means.
 */
function bucketTimingValues(section: BucketTimingSource) {
  return {
    bucket_window_seconds: section.bucket_window_seconds,
    bucket_max_seconds: section.bucket_max_seconds ?? null,
    bucket_bump_seconds: section.bucket_bump_seconds ?? 0,
  };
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
  };
}

function isBucketTimingField(spec: HostConnectionSpec, key: string): key is BucketTimingField {
  return Object.hasOwn(spec.bucketFields, key);
}

/** Names that are keys of every object; a new entry is never filed under one, whatever the pattern allows. */
const PROTOTYPE_KEY_NAMES: ReadonlySet<string> = new Set(['__proto__', 'constructor', 'prototype']);

/** The only body a token write accepts: a secret input, or `null` to clear it. */
function parseToken(body: Record<string, unknown>): SecretInput | null {
  const keys = Object.keys(body);
  if (keys.length !== 1 || !Object.hasOwn(body, 'token')) {
    throw new AdminQueryError('invalid_body', 'Expected { token: SecretInput | null }');
  }
  const token = body.token;
  if (token === null) {
    return null;
  }
  if (typeof token === 'string') {
    validatePlaintextToken(token);
    return token;
  }
  if (typeof token === 'object' && token !== null && !Array.isArray(token)) {
    const record = token as Record<string, unknown>;
    if (typeof record.value === 'string') {
      validatePlaintextToken(record.value);
      if (record.name !== undefined && (typeof record.name !== 'string' || !KEYCHAIN_NAME_PATTERN.test(record.name))) {
        throw new AdminQueryError('invalid_body', 'token.name must use 1-64 letters, digits, "_" or "-"');
      }
      if (typeof record.name === 'string' && PROTOTYPE_KEY_NAMES.has(record.name)) {
        throw new AdminQueryError('invalid_body', `token.name cannot be ${record.name}; choose another entry name`);
      }
      return record.name === undefined ? { value: record.value } : { value: record.value, name: record.name };
    }
    if (typeof record.entry === 'string' && KEYCHAIN_NAME_PATTERN.test(record.entry)) {
      return { entry: record.entry };
    }
  }
  throw new AdminQueryError(
    'invalid_body',
    'token must be a string, { value, name? } or { entry }, or null to clear it',
  );
}

/** A bot token never carries whitespace or control characters; accepting them would only produce a valid file that the platform rejects forever. */
function validatePlaintextToken(token: string): void {
  if (token.length === 0 || token.length > 4_096 || /\s/u.test(token) || /\p{Cc}/u.test(token)) {
    throw new AdminQueryError(
      'invalid_body',
      'token must be a non-empty string without whitespace, or null to clear it',
    );
  }
}

/**
 * Parses `{ bucket_window_seconds?, bucket_max_seconds?, bucket_bump_seconds? }`.
 * `null` removes an optional field; the window cannot be removed. Ranges come
 * from the configuration schema, and cross-field rules (the ceiling covers the
 * window, the idle grace covers the ceiling) are checked on the whole file.
 */
function parseBucketTiming(
  spec: HostConnectionSpec,
  body: Record<string, unknown>,
): ReadonlyMap<BucketTimingField, number | null> {
  const entries = Object.entries(body);
  if (entries.length === 0) {
    throw new AdminQueryError('invalid_body', 'Provide at least one bucket timing field');
  }
  const parsed = new Map<BucketTimingField, number | null>();
  for (const [key, value] of entries) {
    if (!isBucketTimingField(spec, key)) {
      throw new AdminQueryError(
        'invalid_body',
        `Unknown field ${key}; expected bucket_window_seconds, bucket_max_seconds or bucket_bump_seconds`,
      );
    }
    if (value === null && key !== 'bucket_window_seconds') {
      parsed.set(key, null);
      continue;
    }
    if (typeof value !== 'number' || !spec.bucketFields[key].validator.Check(value)) {
      throw new AdminQueryError(
        'invalid_bucket_timing',
        key === 'bucket_window_seconds'
          ? `${spec.section}.bucket_window_seconds must be an integer from 0 to 300`
          : `${spec.section}.${key} must be an integer from 0 to 300, or null to remove it`,
      );
    }
    parsed.set(key, value);
  }
  return parsed;
}

/**
 * The file edits a timing write makes. A value the file already holds, or an
 * optional field set to what its absence already means, is skipped, so a write
 * that changes nothing leaves the file alone.
 */
function bucketTimingEdits(
  spec: HostConnectionSpec,
  file: FileConfig[ConnectionSection],
  values: ReadonlyMap<BucketTimingField, number | null>,
): ConfigEdit[] {
  const edits: ConfigEdit[] = [];
  for (const [key, value] of values) {
    const current = file?.[key];
    const unchanged =
      current === undefined ? value === null || value === spec.bucketFields[key].absent : current === value;
    if (!unchanged) {
      edits.push({ path: [spec.section, key], value: value ?? undefined });
    }
  }
  return edits;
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

  /** Applies edits like every other configuration write and answers with the fresh view. */
  const writeAndRespond = async (
    reloader: ConfigController,
    edits: readonly ConfigEdit[],
    revision: string,
    withSource: boolean,
  ): Promise<Response> => {
    const result = await reloader.writeAndApply(edits, revision);
    if (!result.ok) {
      const message = result.fileWritten
        ? `config.jsonc was updated but not applied: ${result.message}`
        : result.message;
      return json({ error: result.code, message: redact(secrets, message) }, CONFIG_WRITE_STATUS[result.code] ?? 409);
    }
    return json({
      ...(await viewOf(await readConfigFile(reloader, secrets), withSource)),
      apply: { applied: result.applied, restart_required: result.restartRequired, outside_serve: result.outsideServe },
    });
  };

  const writeToken = async (reloader: ConfigController, request: Request, caller: CallerClass): Promise<Response> => {
    const revision = requiredRevision(request);
    if (revision === null) {
      return revisionRequired();
    }
    const input = parseToken(await readJsonObject(request));
    const current = await readConfigFile(reloader, secrets);
    if (revision !== current.revision) {
      return json({ error: 'config_conflict', message: 'The configuration file changed; reload before editing' }, 409);
    }
    const withSource = caller === 'session';
    if (input === null) {
      if (current.loaded.fileConfig[section]?.token === undefined) {
        // Idempotent clear: the token is already absent, and writing an
        // undefined value would fail as a no-op edit.
        return json({
          ...(await viewOf(current, withSource)),
          apply: { applied: [], restart_required: reloader.status().restartRequired, outside_serve: [] },
        });
      }
      return await writeAndRespond(reloader, [{ path: tokenPath, value: undefined }], revision, withSource);
    }
    const currentRef: SecretRef | undefined = current.loaded.fileConfig[section]?.token;
    const resolved = resolveSecretInput(
      input,
      {
        path: tokenName,
        editPath: tokenPath,
        current: currentRef,
        suggestedName: spec.keychainName,
      },
      caller,
      new SecretAllocator(
        new Set((await reloader.keychainSnapshot()).entries.map((entry) => entry.name)),
        // The token path is the only use that matters here; a raw-file usage
        // report would answer it, but an unparsable file must not silently
        // allocate a new entry either, so the exclusive-use re-check inside
        // `writeSecretsAndApply` makes the final call.
        { [spec.keychainName]: [tokenName] },
      ),
    );
    if (resolved.kind !== 'reuse') {
      secrets?.remember(resolved.plaintext);
    }
    const edits: ConfigEdit[] = [];
    if (resolved.kind === 'new' && !sameSecretRef(resolved.ref, currentRef)) {
      edits.push(secretEdit(tokenPath, resolved.plaintext, resolved.name));
    } else if (resolved.kind === 'reuse' && !sameSecretRef(resolved.ref, currentRef)) {
      edits.push({ path: tokenPath, value: resolved.ref });
    }
    // A repair, and an explicit name equal to the entry the file already
    // references but the key jar lacks, move no reference: no edit carries the
    // plaintext, so it is added to the key jar directly.
    const fillsDanglingEntry =
      resolved.kind === 'repair' || (resolved.kind === 'new' && sameSecretRef(resolved.ref, currentRef));
    const secretsWrite: SecretWrite = {
      ...(fillsDanglingEntry ? { add: { [resolved.name]: resolved.plaintext } } : {}),
      ...(resolved.kind === 'rotate'
        ? { replace: [{ name: resolved.name, value: resolved.plaintext, requestedBy: tokenName }] }
        : {}),
    };
    // The manager never retries a configuration error on its own (a revoked
    // token or a missing intent stays that way until someone changes it), so an
    // explicit save is the operator's retry: it reaches the manager even when
    // the token is the one it already holds. Any other state needs no nudge.
    const retry = connections.get(section).status === 'config_error';
    try {
      // One lock hold: revision check, exclusive-use re-check, keychain write
      // (with rollback), file edit (if any), apply.
      const result = await reloader.writeSecretsAndApply(
        edits,
        secretsWrite,
        revision,
        retry ? { reconnect: section } : undefined,
      );
      if (!result.ok) {
        const message = result.fileWritten
          ? `config.jsonc was updated but not applied: ${result.message}`
          : result.message;
        return json({ error: result.code, message: redact(secrets, message) }, CONFIG_WRITE_STATUS[result.code] ?? 409);
      }
      return json({
        ...(await viewOf(await readConfigFile(reloader, secrets), withSource)),
        apply: {
          // A retried connection was rebuilt even though nothing in the file moved.
          applied: retry && !result.applied.includes(tokenName) ? [...result.applied, tokenName] : result.applied,
          restart_required: result.restartRequired,
          outside_serve: result.outsideServe,
        },
      });
    } catch (error) {
      if (error instanceof KeychainError) {
        return json({ error: error.code, message: redact(secrets, error.message) }, keychainErrorStatus(error));
      }
      throw error;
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
    const values = parseBucketTiming(spec, await readJsonObject(request));
    const current = await readConfigFile(reloader, secrets);
    if (revision !== current.revision) {
      return json({ error: 'config_conflict', message: 'The configuration file changed; reload before editing' }, 409);
    }
    const edits = bucketTimingEdits(spec, current.loaded.fileConfig[section], values);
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
      return json({ error: 'config_conflict', message: 'The configuration file changed; reload before editing' }, 409);
    }
    if (current.loaded.config[section].process_bot_messages === enabled) {
      return json({
        ...(await viewOf(current, false)),
        apply: { applied: [], restart_required: [], outside_serve: [] },
      });
    }
    return await writeAndRespond(
      reloader,
      [{ path: [section, 'process_bot_messages'], value: enabled }],
      revision,
      false,
    );
  };

  return {
    async handle(request: Request, segments: readonly string[], caller: CallerClass): Promise<Response | undefined> {
      const route = segments.join('/');
      if (route !== section && route !== timingRoute && route !== botMessagesRoute) {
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
      if (request.method === 'GET') {
        return json(await viewOf(await readConfigFile(reloader, secrets), caller === 'session'));
      }
      if (request.method === 'PUT') {
        return await writeToken(reloader, request, caller);
      }
      return json({ error: 'method_not_allowed', message: `Unsupported ${spec.label} operation` }, 405);
    },
  };
}
