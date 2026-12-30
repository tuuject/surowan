import {
  cost,
  type DisplayBlock,
  field,
  items,
  keyValueBlock,
  num,
  percent,
  str,
  tableBlock,
  time,
  yes,
} from '../blocks.ts';
import { type Declaration, pageBlocks } from './reads.ts';

/**
 * A charge either belongs to an invocation or never had one (a decision, an image
 * attempt, a mouthpiece draft); a purged invocation still has its id, but the
 * link is dead. Three cases, three readings.
 */
function invocationLink(invocation: unknown): string {
  if (invocation === null || invocation === undefined) {
    return 'no invocation';
  }
  const id = str(field(invocation, 'id'));
  return field(invocation, 'available') === false ? `${id} (purged)` : id;
}

/**
 * The reads that show what the bot has been doing: the overview, the usage
 * series and both views of the spending ledger.
 */

export const DECLARATIONS: ReadonlyMap<string, Declaration> = new Map<string, Declaration>([
  ['overview', overview],
  ['usage', usage],
  ['cost list', costList],
  ['cost summary', costSummary],
]);

function overview(body: unknown): readonly DisplayBlock[] {
  const runtime = field(body, 'runtime_status');
  const blocks: DisplayBlock[] = [
    keyValueBlock(
      [
        { key: 'generated_at', value: time(field(body, 'generated_at')) },
        { key: 'messages', value: num(field(body, 'message_count')) },
        { key: 'cached_analyses', value: num(field(body, 'cached_analysis_count')) },
        { key: 'sleeping', value: yes(field(runtime, 'sleeping')) },
        { key: 'sleep_until', value: time(field(runtime, 'sleep_until')) },
      ],
      'Overview',
    ),
  ];
  const states = items(body, 'invocation_states').map((row) => [str(field(row, 'label')), num(field(row, 'count'))]);
  if (states.length > 0) {
    blocks.push(tableBlock(['state', 'count'], states, 'Invocations'));
  }
  const tools = items(body, 'top_tools').map((row) => [str(field(row, 'label')), num(field(row, 'count'))]);
  if (tools.length > 0) {
    blocks.push(tableBlock(['tool', 'count'], tools, 'Top tools'));
  }
  const usage = items(body, 'daily_usage').map((row) => [
    str(field(row, 'resource')),
    str(field(row, 'metric')),
    str(field(row, 'scope')),
    num(field(row, 'amount')),
  ]);
  if (usage.length > 0) {
    blocks.push(tableBlock(['resource', 'metric', 'scope', 'amount'], usage, "Today's usage"));
  }
  return blocks;
}

function usage(body: unknown): readonly DisplayBlock[] {
  const series = items(body, 'series').map((row) => [
    str(field(row, 'date')),
    num(field(row, 'model_tokens')),
    num(field(row, 'vision_tokens')),
    num(field(row, 'tool_calls')),
    num(field(row, 'agent_invocations')),
  ]);
  return [tableBlock(['date', 'model tokens', 'vision tokens', 'tool calls', 'invocations'], series, 'Usage')];
}

function costList(body: unknown): readonly DisplayBlock[] {
  const rows = items(body, 'items').map((row) => [
    str(field(row, 'id')),
    time(field(row, 'occurred_at')),
    str(field(row, 'role')),
    str(field(row, 'provider')),
    str(field(row, 'model')),
    cost(field(row, 'cost')),
    invocationLink(field(row, 'invocation')),
  ]);
  return [
    keyValueBlock(
      [
        { key: 'total', value: num(field(body, 'total')) },
        { key: 'total_cost', value: cost(field(body, 'total_cost')) },
      ],
      'Spending ledger',
    ),
    ...pageBlocks(body),
    tableBlock(['id', 'occurred_at', 'role', 'provider', 'model', 'cost', 'invocation'], rows, 'Entries'),
  ];
}

function costSummary(body: unknown): readonly DisplayBlock[] {
  const tokens = field(body, 'tokens');
  const blocks: DisplayBlock[] = [
    keyValueBlock(
      [
        { key: 'range', value: str(field(body, 'range')) },
        { key: 'timezone', value: str(field(body, 'timezone')) },
        { key: 'from', value: time(field(body, 'from')) },
        { key: 'to', value: time(field(body, 'to')) },
        { key: 'total_cost', value: cost(field(body, 'total_cost')) },
        { key: 'entries', value: `${num(field(body, 'entry_count'))} (${num(field(body, 'free_entry_count'))} free)` },
        { key: 'input_tokens', value: num(field(tokens, 'input_tokens')) },
        { key: 'output_tokens', value: num(field(tokens, 'output_tokens')) },
        { key: 'cache_read_tokens', value: num(field(tokens, 'cache_read_tokens')) },
        { key: 'cache_write_tokens', value: num(field(tokens, 'cache_write_tokens')) },
        { key: 'agent_cache_hit_rate', value: percent(field(body, 'agent_cache_hit_rate')) },
      ],
      'Spending summary',
    ),
  ];
  const roles = items(body, 'by_role').map((row) => [
    str(field(row, 'role')),
    cost(field(row, 'cost')),
    num(field(row, 'entries')),
    num(field(row, 'input_tokens')),
    num(field(row, 'output_tokens')),
    percent(field(row, 'cache_hit_rate')),
  ]);
  if (roles.length > 0) {
    blocks.push(tableBlock(['role', 'cost', 'entries', 'input', 'output', 'cache hit'], roles, 'By role'));
  }
  const models = items(body, 'by_model').map((row) => [
    str(field(row, 'provider')),
    str(field(row, 'model')),
    cost(field(row, 'cost')),
    num(field(row, 'entries')),
    percent(field(row, 'agent_cache_hit_rate')),
  ]);
  if (models.length > 0) {
    blocks.push(tableBlock(['provider', 'model', 'cost', 'entries', 'cache hit'], models, 'By model'));
  }
  return blocks;
}
