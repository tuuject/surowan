import { CONFIG_WRITE_STATUS, readConfigFile } from '../../../admin-api/config-file.ts';
import { json, readJsonObject, requiredRevision, revisionRequired } from '../../../admin-api/http.ts';
import type { FileConfig } from '../../../platform/config/index.ts';
import { DISCORD_ID_PATTERN } from '../../../platform/config/schema-sections.ts';
import type { ConfigController } from '../../../platform/config/write.ts';
import { MAX_SQLITE_ROW_ID } from '../../../platform/host-profile.ts';
import type { HostKind } from '../../../platform/im-host/identity.ts';
import type { SecretStore } from '../../../platform/secrets.ts';
import { AdminQueryError } from '../../../store/admin-query/common.ts';
import { DEFAULT_ADMIN_HOST, parseHostFilter } from '../../../store/admin-query/hosts.ts';

export interface AdminsAdminDeps {
  readonly configReloader: ConfigController | undefined;
  readonly secrets: SecretStore | undefined;
}

/**
 * One host's bot admin whitelist: the `admins` field of its config section.
 * IDs travel as decimal strings in this module; each host turns them into the
 * shape its section spells them with only when the list is written back.
 */
interface AdminList {
  readonly section: 'telegram' | 'discord';
  /** The field an entry is named by, in a request body and in each listed item. */
  readonly field: 'telegram_user_id' | 'discord_user_id';
  readonly label: string;
  readonly read: (file: FileConfig) => readonly string[];
  /** Reads one ID from a body value or a path segment; `name` is what the error calls it. */
  readonly parse: (value: unknown, name: string) => string;
  readonly toFile: (ids: readonly string[]) => readonly (number | string)[];
}

/**
 * Telegram keeps the API it had before a second host existed: `telegram_user_id`
 * is a positive safe integer in the body and the file, a string in the response.
 */
const TELEGRAM_ADMINS: AdminList = {
  section: 'telegram',
  field: 'telegram_user_id',
  label: 'Telegram',
  read: (file) => (file.telegram?.admins ?? []).map((id) => id.toString()),
  parse: (value, name) => {
    const parsed =
      typeof value === 'number' ? value : typeof value === 'string' && /^\d+$/.test(value) ? Number(value) : Number.NaN;
    if (!Number.isSafeInteger(parsed) || parsed <= 0) {
      throw new AdminQueryError('invalid_telegram_user_id', `${name} must be a positive safe integer`, 400);
    }
    return parsed.toString();
  },
  toFile: (ids) => ids.map(Number),
};

const DISCORD_ID = new RegExp(DISCORD_ID_PATTERN);

/**
 * A Discord user ID is a Snowflake: a decimal string everywhere, never a JSON
 * number, which would already have lost its last digits before this ran.
 */
const DISCORD_ADMINS: AdminList = {
  section: 'discord',
  field: 'discord_user_id',
  label: 'Discord',
  read: (file) => file.discord?.admins ?? [],
  parse: (value, name) => {
    if (typeof value !== 'string' || !DISCORD_ID.test(value) || BigInt(value) > MAX_SQLITE_ROW_ID) {
      throw new AdminQueryError('invalid_discord_user_id', `${name} must be a Discord user ID string`, 400);
    }
    return value;
  },
  toFile: (ids) => ids,
};

/** The whitelist `?host=` names: Telegram's unless another host is named, as before Discord existed. */
function adminList(host: HostKind): AdminList {
  switch (host) {
    case 'telegram':
      return TELEGRAM_ADMINS;
    case 'discord':
      return DISCORD_ADMINS;
    case 'playground':
      throw new AdminQueryError('invalid_host', 'A Playground room has no bot admins');
    default: {
      const unreachable: never = host;
      return unreachable;
    }
  }
}

/**
 * GET shows one host's on-disk whitelist with the config revision; POST/DELETE
 * write that field through the reloader, so a successful write is hot-applied
 * like every other configuration write.
 */
export function createAdminsAdminHandler(deps: AdminsAdminDeps) {
  const { configReloader, secrets } = deps;

  const adminItems = (list: AdminList, ids: readonly string[]): Record<string, string>[] =>
    ids.map((id) => ({ [list.field]: id }));

  const adminsView = async (reloader: ConfigController, list: AdminList): Promise<Response> => {
    const { loaded, revision } = await readConfigFile(reloader, secrets);
    return json({ items: adminItems(list, list.read(loaded.fileConfig)), revision });
  };

  const writeAdmins = async (
    reloader: ConfigController,
    list: AdminList,
    request: Request,
    removeId?: string,
  ): Promise<Response> => {
    const revision = requiredRevision(request);
    if (revision === null) {
      return revisionRequired();
    }
    const { loaded, revision: currentRevision } = await readConfigFile(reloader, secrets);
    if (revision !== currentRevision) {
      return json({ error: 'config_conflict', message: 'The configuration file changed; reload before editing' }, 409);
    }
    const current = list.read(loaded.fileConfig);
    let merged: string[];
    if (removeId === undefined) {
      const added = list.parse((await readJsonObject(request))[list.field], list.field);
      // Adding an existing ID is a no-op; a no-change edit would fail the write.
      if (current.includes(added)) {
        return json({
          items: adminItems(list, current),
          revision: currentRevision,
          apply: { applied: [], restart_required: [], outside_serve: [] },
        });
      }
      merged = [...current, added];
    } else {
      const removed = list.parse(removeId, 'admin_id');
      if (!current.includes(removed)) {
        return json(
          { error: 'not_found', message: `The ${list.label} user ID is not in the bot admin whitelist` },
          404,
        );
      }
      merged = current.filter((entry) => entry !== removed);
    }
    const result = await reloader.writeAndApply(
      [{ path: [list.section, 'admins'], value: list.toFile(merged) }],
      revision,
    );
    if (!result.ok) {
      const message = result.fileWritten
        ? `config.jsonc was updated but not applied: ${result.message}`
        : result.message;
      return json({ error: result.code, message }, CONFIG_WRITE_STATUS[result.code] ?? 409);
    }
    const view = await readConfigFile(reloader, secrets);
    return json({
      items: adminItems(list, list.read(view.loaded.fileConfig)),
      revision: view.revision,
      apply: { applied: result.applied, restart_required: result.restartRequired, outside_serve: result.outsideServe },
    });
  };

  return {
    async handle(request: Request, segments: readonly string[]): Promise<Response | undefined> {
      if (segments[0] !== 'admins') {
        return undefined;
      }
      const listing = segments.length === 1 && (request.method === 'GET' || request.method === 'POST');
      const removing = segments.length === 2 && request.method === 'DELETE';
      if (!listing && !removing) {
        return undefined;
      }
      const reloader = configReloader;
      if (reloader === undefined) {
        return json({ error: 'admins_unavailable', message: 'Configuration reloading is not wired' }, 503);
      }
      const list = adminList(parseHostFilter(new URL(request.url).searchParams.get('host')) ?? DEFAULT_ADMIN_HOST);
      if (request.method === 'GET') {
        return await adminsView(reloader, list);
      }
      return await writeAdmins(reloader, list, request, removing ? (segments[1] ?? '') : undefined);
    },
  };
}
