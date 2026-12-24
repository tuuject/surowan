import type { CallToolResult, Tool } from '@modelcontextprotocol/sdk/types.js';
import { type AdminAccess, type EndpointSpec, specAccess } from '@surowan/admin-surface';
import Type from 'typebox';
import { Value } from 'typebox/value';
import { searchQuery, searchScore } from '../../../platform/text-search.ts';
import { accessAllowed } from '../api-keys.ts';
import { DOCS_TOOLS, jsonResult, SKILL_READ_TOOL_NAME, toolError } from './docs/tools.ts';
import { callTool, TOOL_CATALOG, type ToolCatalog, type ToolContext } from './tools.ts';

const KEY = 'surowan_key_show';
const HELP = 'surowan_help';
const READ = 'surowan_run_read';
const WRITE = 'surowan_run_write';
const PAGE_SIZE = 10;

export const MINIMAL_INSTRUCTIONS = [
  `Before using Surowan administration tools, call ${SKILL_READ_TOOL_NAME} with no arguments, then ${KEY} to check permissions. Do not use a local Skill reader or filesystem tools.`,
  `This endpoint has five tools. Use ${HELP} with query to find commands or command for the exact arguments. Commands are not separate tools. Use the returned dispatcher (${READ} or ${WRITE}).`,
  'Stop on missing permissions. Get explicit approval before writes or charges. Only pass args.confirm:true after approval; use args.dry_run:true for a preview.',
].join('\n');

const commandName = Type.String({
  minLength: 1,
  maxLength: 128,
  description: 'Exact command from surowan_help, e.g. invocation list.',
});
const helpInput = Type.Object(
  {
    query: Type.Optional(Type.String({ maxLength: 200, description: 'Keywords, e.g. replay. Omit to browse.' })),
    command: Type.Optional(commandName),
    offset: Type.Optional(Type.Integer({ minimum: 0, description: 'next_offset from the previous result.' })),
  },
  { additionalProperties: false },
);
const runInput = Type.Object(
  {
    command: commandName,
    args: Type.Optional(
      Type.Object(
        {},
        {
          additionalProperties: true,
          description:
            'Command arguments as described by surowan_help, including body, if_match, confirm and dry_run when applicable.',
        },
      ),
    ),
  },
  { additionalProperties: false },
);

interface Command {
  readonly command: string;
  readonly tool: Tool;
  /** Only the three bundled documentation lookups have no Admin route. */
  readonly spec?: EndpointSpec;
}

function standardTool(name: string): Tool {
  const tool = TOOL_CATALOG.tools.find((candidate) => candidate.name === name);
  if (!tool) {
    throw new Error(`Missing shared MCP tool: ${name}`);
  }
  return tool;
}

const keyTool = standardTool(KEY);

// Build from the exposed catalog, never the wider Admin surface or an arbitrary path.
const commands = new Map<string, Command>();
for (const { spec, tool } of TOOL_CATALOG.entries) {
  commands.set(spec.command, { command: spec.command, spec, tool });
}
for (const tool of DOCS_TOOLS) {
  if (tool.name.startsWith('surowan_docs_')) {
    const command = tool.name.slice('surowan_'.length).replaceAll('_', ' ');
    commands.set(command, { command, tool });
  }
}

function accessOf(entry: Command): AdminAccess {
  return entry.spec === undefined ? 'read' : specAccess(entry.spec);
}

function dispatcher(entry: Command): string {
  return accessOf(entry) === 'read' ? READ : WRITE;
}

function describe(entry: Command, context: ToolContext) {
  const access = accessOf(entry);
  return {
    command: entry.command,
    summary: entry.spec?.summary ?? entry.tool.description,
    access,
    allowed: accessAllowed(context.permissions, access),
    confirm: entry.spec?.confirm ?? null,
    revision: entry.spec?.revision ?? null,
    dispatcher: dispatcher(entry),
  };
}

/** Show the envelope and required slots, never pre-authorize a real action. */
function example(entry: Command) {
  const args: Record<string, unknown> = { dry_run: true };
  for (const arg of entry.spec?.positional ?? []) {
    if (!arg.optional) {
      args[arg.name] = arg.values?.[0] ?? (arg.kind === 'decimal' ? '123' : `<${arg.name}>`);
    }
  }
  if (entry.spec?.body === true) {
    args.body = entry.spec.fileField ? { [entry.spec.fileField]: '<text>' } : {};
  }
  if (entry.spec?.revision === 'entry' || entry.spec?.revision === 'prompt') {
    args.if_match = entry.spec.revision === 'entry' ? '<revision>' : '<content_hash>';
  }
  if (entry.spec?.confirm) {
    args.confirm = false;
  }
  if (entry.command === 'docs read') {
    args.id = 'mcp/skill';
  }
  if (entry.command === 'docs search') {
    args.query = 'replay';
  }
  return { name: dispatcher(entry), arguments: { command: entry.command, args } };
}

function unknownCommand(): CallToolResult {
  return toolError(`Unknown command. Use ${HELP} with query to find the exact command name.`);
}

function help(args: Readonly<Record<string, unknown>>, context: ToolContext): CallToolResult {
  if (
    !Value.Check(helpInput, args) ||
    (args.command !== undefined && (args.query !== undefined || args.offset !== undefined))
  ) {
    return toolError(`Use ${HELP} with either command or query and optional offset, or {} to browse.`);
  }
  if (args.command !== undefined) {
    const entry = commands.get(args.command);
    if (!entry) {
      return unknownCommand();
    }
    return jsonResult({
      ...describe(entry, context),
      method: entry.spec?.method ?? null,
      path: entry.spec ? `/api/${entry.spec.path}` : null,
      input_schema: entry.tool.inputSchema,
      example: example(entry),
    });
  }
  const query = searchQuery(args.query ?? '');
  const offset = args.offset ?? 0;
  const hits = [...commands.values()]
    .map((entry) => ({
      entry,
      score:
        query.phrase === ''
          ? 1
          : searchScore(query, [
              [entry.command, 4],
              [entry.command.replaceAll('-', ' '), 3],
              [entry.spec?.summary ?? entry.tool.description ?? '', 1],
              [entry.spec?.path ?? '', 1],
            ]),
    }))
    .filter(({ score }) => score > 0)
    .sort((a, b) => b.score - a.score);
  return jsonResult({
    commands: hits.slice(offset, offset + PAGE_SIZE).map(({ entry }) => describe(entry, context)),
    total: hits.length,
    next_offset: offset + PAGE_SIZE < hits.length ? offset + PAGE_SIZE : null,
  });
}

async function run(
  name: string,
  input: Readonly<Record<string, unknown>>,
  context: ToolContext,
): Promise<CallToolResult> {
  if (!Value.Check(runInput, input)) {
    return toolError(`Expected {command: string, args?: object}. See ${HELP}.`);
  }
  const entry = commands.get(input.command);
  if (!entry) {
    return unknownCommand();
  }
  if (name !== dispatcher(entry)) {
    return toolError(`This command requires ${dispatcher(entry)} (${accessOf(entry)} permission).`);
  }
  const args: Record<string, unknown> = { ...input.args };
  const schema = entry.tool.inputSchema;
  // The common executor checks confirmation and revisions for live calls. A preview needs neither.
  const required = schema.required?.filter((key) => key !== 'confirm' && key !== 'if_match');
  if (!Value.Check({ ...schema, required: required ?? [] }, args)) {
    return toolError(`Invalid arguments for ${entry.command}. See ${HELP} with command for the input schema.`);
  }
  if (!entry.spec) {
    return await TOOL_CATALOG.call(entry.tool.name, args, context);
  }
  return await callTool(entry.spec, args, context, (command) => `${WRITE} with command "${command}"`);
}

export const MINIMAL_CATALOG: Pick<ToolCatalog, 'tools' | 'call'> = {
  tools: [
    standardTool(SKILL_READ_TOOL_NAME),
    keyTool,
    {
      name: HELP,
      description:
        'Find Surowan commands by query or browse with {} (10 per page). Pass command alone for its args schema, permissions, confirmation, dispatcher and example preview. No execution.',
      inputSchema: { ...helpInput },
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    {
      name: READ,
      description:
        'Run a free read-only command (configuration, audit, chats, prompts, models, documents or preflight). Find commands with surowan_help. Never writes or incurs charges.',
      inputSchema: { ...runInput },
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: false, openWorldHint: false },
    },
    {
      name: WRITE,
      description:
        'Run a write or paid command, including paid-only operations. Check surowan_help first. Get explicit approval before execution. Preview with args.dry_run:true; destructive or billed actions require args.confirm:true.',
      inputSchema: { ...runInput },
      annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: true },
    },
  ],
  async call(name, args, context) {
    switch (name) {
      case KEY:
        if (!Value.Check(keyTool.inputSchema, args)) {
          return toolError(`Invalid arguments for ${KEY}.`);
        }
        return await TOOL_CATALOG.call(name, args, context);
      case SKILL_READ_TOOL_NAME:
        return await TOOL_CATALOG.call(name, args, context);
      case HELP:
        return help(args, context);
      case READ:
      case WRITE:
        return await run(name, args, context);
      default:
        return toolError(`Unknown tool. Use ${HELP} to find a command and its dispatcher.`);
    }
  },
};
