import {
  cost,
  type DisplayBlock,
  field,
  items,
  keyValueBlock,
  num,
  str,
  tableBlock,
  time,
  truncate,
  yes,
} from '../blocks.ts';
import { chatLabel, type Declaration, pageBlocks } from './reads.ts';

/**
 * The reads troubleshooting starts with: the invocation listing and detail, the
 * warnings and the Memo Pad.
 */

export const DECLARATIONS: ReadonlyMap<string, Declaration> = new Map<string, Declaration>([
  ['invocation list', invocationList],
  ['invocation show', invocationShow],
  ['warning list', warningList],
  ['memo list', memoList],
]);

function invocationList(body: unknown): readonly DisplayBlock[] {
  const rows = items(body, 'items').map((row) => {
    const chat = field(row, 'chat');
    return [
      str(field(row, 'id')),
      str(field(row, 'state')),
      time(field(row, 'created_at')),
      truncate(chatLabel(chat), 30),
      num(field(row, 'total_tokens')),
      cost(field(row, 'total_cost')),
      str(field(row, 'error_code') ?? field(row, 'completion_reason')),
    ];
  });
  return [
    ...pageBlocks(body),
    tableBlock(['id', 'state', 'created_at', 'chat', 'tokens', 'cost', 'reason / error'], rows, 'Invocations'),
  ];
}

function invocationShow(body: unknown): readonly DisplayBlock[] {
  const chat = field(body, 'chat');
  const resume = field(body, 'resume');
  const blocks: DisplayBlock[] = [
    keyValueBlock(
      [
        { key: 'id', value: str(field(body, 'id')) },
        { key: 'state', value: str(field(body, 'state')) },
        { key: 'created_at', value: time(field(body, 'created_at')) },
        { key: 'started_at', value: time(field(body, 'started_at')) },
        { key: 'finished_at', value: time(field(body, 'finished_at')) },
        { key: 'completion_reason', value: str(field(body, 'completion_reason')) },
        { key: 'error_code', value: str(field(body, 'error_code')) },
        { key: 'chat', value: chatLabel(chat) },
        { key: 'tokens', value: num(field(body, 'total_tokens')) },
        { key: 'cost', value: cost(field(body, 'total_cost')) },
        {
          key: 'sends / tool calls / turns',
          value: `${num(field(body, 'sends_used'))} / ${num(field(body, 'tool_calls_used'))} / ${num(field(body, 'turns_used'))}`,
        },
        { key: 'config_hash', value: str(field(body, 'config_hash')) },
        { key: 'resume', value: str(field(resume, 'reason') ?? yes(field(resume, 'available'))) },
      ],
      'Invocation',
    ),
  ];
  const calls = items(body, 'tool_calls').map((row) => [
    str(field(row, 'tool_name')),
    str(field(row, 'state')),
    yes(field(row, 'side_effect')),
    num(field(row, 'duration_ms')),
    str(field(row, 'error_code')),
  ]);
  if (calls.length > 0) {
    blocks.push(tableBlock(['tool', 'state', 'side effect', 'duration ms', 'error'], calls, 'Tool calls'));
  }
  const modelCalls = items(body, 'model_calls').map((row) => [
    str(field(row, 'role')),
    str(field(row, 'model')),
    str(field(row, 'state')),
    num(field(row, 'total_tokens')),
    cost(field(row, 'cost')),
    num(field(row, 'duration_ms')),
    str(field(row, 'error_code')),
  ]);
  if (modelCalls.length > 0) {
    blocks.push(
      tableBlock(['role', 'model', 'state', 'tokens', 'cost', 'duration ms', 'error'], modelCalls, 'Model calls'),
    );
  }
  return blocks;
}

function warningList(body: unknown): readonly DisplayBlock[] {
  const standing = items(body, 'standing').map((row) => [
    str(field(row, 'code')),
    str(field(row, 'severity')),
    time(field(row, 'updated_at')),
  ]);
  const events = items(body, 'items').map((row) => [
    str(field(row, 'id')),
    str(field(row, 'severity')),
    str(field(row, 'code')),
    time(field(row, 'created_at')),
    yes(field(row, 'read_at') !== null && field(row, 'read_at') !== undefined),
  ]);
  return [
    ...pageBlocks(body),
    keyValueBlock(
      [
        { key: 'unread', value: num(field(body, 'unread_count')) },
        { key: 'events', value: num(field(body, 'total')) },
        { key: 'standing', value: num(standing.length) },
        { key: 'generated_at', value: time(field(body, 'generated_at')) },
      ],
      'Warnings',
    ),
    ...(standing.length === 0 ? [] : [tableBlock(['code', 'severity', 'updated_at'], standing, 'Standing')]),
    ...(events.length === 0 ? [] : [tableBlock(['id', 'severity', 'code', 'created_at', 'read'], events, 'Events')]),
  ];
}

function memoList(body: unknown): readonly DisplayBlock[] {
  const rows = items(body, 'items').map((row) => {
    const chat = field(row, 'chat');
    return [
      str(field(row, 'id')),
      truncate(chatLabel(chat), 30),
      truncate(field(row, 'summary'), 60),
      time(field(row, 'expires_at')),
      yes(field(row, 'expired')),
    ];
  });
  return [...pageBlocks(body), tableBlock(['id', 'chat', 'summary', 'expires_at', 'expired'], rows, 'Memo Pad')];
}
