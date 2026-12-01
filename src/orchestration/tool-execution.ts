import type { AgentTool } from '@earendil-works/pi-agent-core';
import type { SecretStore } from '../platform/secrets.ts';
import { INTERNAL_TOOL_ERROR_CODE, INTERNAL_TOOL_ERROR_TEXT, ToolError } from '../platform/tool-error.ts';

type ToolRun = { readonly invocation_id: string } | { readonly replay_id: string };

/** Pi turns thrown errors into model-visible text, so sanitize at the throw site. */
export function modelToolError(
  error: unknown,
  secrets: SecretStore,
  run: ToolRun,
  toolName: string,
  toolCallId: string | null,
): ToolError {
  if (error instanceof ToolError && error.cause === undefined) {
    return error;
  }
  let detail = 'Could not format the thrown error';
  try {
    detail = secrets.redactError(error);
  } catch {
    // Formatting diagnostics cannot replace the safe tool response.
  }
  console.error(
    JSON.stringify({
      event: 'tool_execution_failed',
      ...run,
      tool_call_id: toolCallId,
      tool_name: toolName,
      error_code: INTERNAL_TOOL_ERROR_CODE,
      error: detail,
      at: new Date().toISOString(),
    }),
  );
  return error instanceof ToolError ? error : new ToolError(INTERNAL_TOOL_ERROR_TEXT);
}

export function guardToolExecution(tool: AgentTool, secrets: SecretStore, run: ToolRun): AgentTool {
  const prepare = tool.prepareArguments;
  return {
    ...tool,
    ...(prepare === undefined
      ? {}
      : {
          prepareArguments: (args) => {
            try {
              return prepare.call(tool, args);
            } catch (error) {
              throw modelToolError(error, secrets, run, tool.name, null);
            }
          },
        }),
    execute: async (id, args, signal, onUpdate) => {
      try {
        return await tool.execute(id, args, signal, onUpdate);
      } catch (error) {
        throw modelToolError(error, secrets, run, tool.name, id);
      }
    },
  };
}
