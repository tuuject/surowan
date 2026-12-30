import {
  type DisplayBlock,
  field,
  items,
  keyValueBlock,
  list,
  num,
  str,
  tableBlock,
  time,
  truncate,
  yes,
} from '../blocks.ts';
import type { Declaration } from './reads.ts';

/**
 * The reads an operator reaches for to see what the bot is configured with: the
 * caller's own key, the running build, the configured Chats, providers, models,
 * prompt versions and the configuration status.
 */

export const DECLARATIONS: ReadonlyMap<string, Declaration> = new Map<string, Declaration>([
  ['key show', keyShow],
  ['version show', versionShow],
  ['chat list', chatList],
  ['provider list', providerList],
  ['models list', modelsList],
  ['prompt versions', promptVersions],
  ['config status', configStatus],
]);

function keyShow(body: unknown): readonly DisplayBlock[] {
  const permissions = field(body, 'permissions');
  return [
    keyValueBlock(
      [
        { key: 'id', value: str(field(body, 'id')) },
        { key: 'name', value: str(field(body, 'name')) },
        { key: 'kind', value: str(field(body, 'kind')) },
        { key: 'mode', value: str(field(body, 'mode')) },
        { key: 'read', value: yes(field(permissions, 'read_all')) },
        { key: 'write', value: yes(field(permissions, 'write_all')) },
        { key: 'paid', value: yes(field(permissions, 'execute_paid_operations')) },
        { key: 'fingerprint', value: str(field(body, 'fingerprint')) },
      ],
      'Credential',
    ),
  ];
}

function versionShow(body: unknown): readonly DisplayBlock[] {
  return [
    keyValueBlock(
      [
        { key: 'version', value: str(field(body, 'version')) },
        { key: 'channel', value: str(field(body, 'channel')) },
      ],
      'Surowan',
    ),
  ];
}

function chatList(body: unknown): readonly DisplayBlock[] {
  const rows = items(body, 'items').map((row) => {
    const active = field(row, 'active');
    const saved = field(row, 'saved');
    // The listing is the union of the file and the running process, so a row can
    // be saved without running (a pending addition) or running without being
    // saved (a removal that has not been applied).
    const effective = field(active, 'effective') ?? field(saved, 'effective');
    return [
      str(field(row, 'id')),
      str(field(row, 'runtime_chat_id')),
      truncate(field(row, 'title'), 40),
      str(field(row, 'type')),
      yes(saved !== null && saved !== undefined),
      yes(active !== null && active !== undefined),
      str(field(effective, 'provider')),
      str(field(effective, 'model')),
      str(field(effective, 'thinking_level')),
    ];
  });
  return [
    keyValueBlock(
      [
        { key: 'host', value: str(field(body, 'host_kind')) },
        { key: 'revision', value: str(field(body, 'revision')) },
        { key: 'timezone', value: str(field(body, 'timezone')) },
        { key: 'restart_required', value: list(field(body, 'restart_required')) },
      ],
      'Chats',
    ),
    tableBlock(
      ['id', 'runtime id', 'title', 'type', 'saved', 'active', 'provider', 'model', 'thinking'],
      rows,
      'Configured chats',
    ),
  ];
}

function providerList(body: unknown): readonly DisplayBlock[] {
  const agent = field(body, 'agent');
  const rows = items(body, 'providers').map((row) => {
    const kind = str(field(row, 'kind'));
    return [
      str(field(row, 'alias')),
      kind,
      kind === 'builtin' ? str(field(row, 'provider')) : str(field(row, 'api')),
      str(field(row, 'base_url')),
      list(field(row, 'models')),
    ];
  });
  return [
    keyValueBlock(
      [
        { key: 'revision', value: str(field(body, 'revision')) },
        { key: 'agent provider', value: str(field(agent, 'provider')) },
        { key: 'agent model', value: str(field(agent, 'model')) },
        { key: 'supervised', value: yes(field(body, 'supervised')) },
        { key: 'restart_required', value: list(field(body, 'restart_required')) },
      ],
      'Providers',
    ),
    tableBlock(['alias', 'kind', 'provider / api', 'base url', 'models'], rows, 'Configured providers'),
  ];
}

function modelsList(body: unknown): readonly DisplayBlock[] {
  const rows = items(body, 'models').map((row) => [
    str(field(row, 'provider')),
    str(field(row, 'model')),
    str(field(row, 'nickname') ?? field(row, 'name')),
    num(field(row, 'context_window')),
    num(field(row, 'max_tokens')),
    list(field(row, 'input')),
    yes(field(row, 'reasoning')),
    list(field(row, 'thinking_levels')),
  ]);
  return [
    keyValueBlock(
      [
        { key: 'source', value: str(field(body, 'source')) },
        { key: 'generation', value: num(field(body, 'generation')) },
      ],
      'Models',
    ),
    tableBlock(
      ['provider', 'model', 'name', 'context', 'max tokens', 'input', 'reasoning', 'thinking levels'],
      rows,
      'Text models',
    ),
  ];
}

function promptVersions(body: unknown): readonly DisplayBlock[] {
  const rows = items(body, 'items').map((row) => [
    str(field(row, 'seq')),
    str(field(row, 'id')),
    str(field(row, 'content_hash')),
    num(field(row, 'content_chars')),
    str(field(row, 'source')),
    truncate(field(row, 'note'), 40),
    time(field(row, 'created_at')),
  ]);
  return [
    keyValueBlock(
      [
        { key: 'scope', value: str(field(body, 'scope')) },
        { key: 'chat_id', value: str(field(body, 'chat_id')) },
        { key: 'retained', value: num(field(body, 'retained')) },
      ],
      'Prompt versions',
    ),
    tableBlock(['seq', 'id', 'hash', 'chars', 'source', 'note', 'created_at'], rows, 'Versions'),
  ];
}

function configStatus(body: unknown): readonly DisplayBlock[] {
  return [
    keyValueBlock(
      [
        { key: 'generation', value: num(field(body, 'generation')) },
        { key: 'active_hash', value: str(field(body, 'active_hash')) },
        { key: 'file_hash', value: str(field(body, 'file_hash')) },
        { key: 'restart_required', value: list(field(body, 'restart_required')) },
        { key: 'last_error', value: str(field(body, 'last_error')) },
      ],
      'Configuration',
    ),
  ];
}
