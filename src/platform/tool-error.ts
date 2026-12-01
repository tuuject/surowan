/** A tool failure whose message was written for the model. */
export class ToolError extends Error {}

export const INTERNAL_TOOL_ERROR_CODE = 'internal_tool_error';
export const INTERNAL_TOOL_ERROR_TEXT = 'Tool execution failed due to an internal error.';
