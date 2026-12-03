import type { AgentTool } from '@earendil-works/pi-agent-core';
import Type from 'typebox';
import type { ToolAudit } from '../store/tool-audit.ts';

export const END_INVOCATION_TOOL_NAME = 'end_invocation';

export const EndInvocationInputSchema = Type.Object({}, { additionalProperties: false });

/** What the model reads back; replay answers with the same text. */
export const END_INVOCATION_RESULT =
  'This invocation ends once the tool calls of this response finish; no further turn runs in it.';

/**
 * The `end_invocation` primitive: the model closes its own run. The tool only
 * records the request; the turn-boundary hook ends the run once the tool calls
 * of the response finish, so a `send` in the same response still goes out.
 *
 * A run that stays open keeps attaching every batch that becomes due during
 * its idle grace, and an attached batch skips the participation gates. Ending
 * the run hands later messages back to the scheduler, which decides afresh
 * whether a new invocation opens. The Conversation Context is untouched.
 */
export function createEndInvocationTool(options: {
  readonly audit: ToolAudit;
  readonly onEnd: () => void;
}): AgentTool<typeof EndInvocationInputSchema, Record<string, never>> {
  return {
    name: END_INVOCATION_TOOL_NAME,
    label: 'End invocation',
    description:
      'Ends this invocation: once the tool calls of this response finish, no further turn runs, and messages that arrive later reach you only through a new invocation, which the normal participation rules decide whether to open. You SHOULD call it when you decide to stop talking for now: members ask you to be quieter or say you talk too much, the conversation has moved on without you, or you notice yourself repeating the same kind of reply. Anything you still want to say MUST be sent with send in the same response or earlier. You MUST NOT use it to drop an unfinished request someone made of you.',
    parameters: EndInvocationInputSchema,
    executionMode: 'sequential',
    execute: async (toolCallId, input) => {
      const record = options.audit.start(toolCallId, END_INVOCATION_TOOL_NAME, JSON.stringify(input), false);
      options.onEnd();
      record.succeed(END_INVOCATION_RESULT);
      return { content: [{ type: 'text', text: END_INVOCATION_RESULT }], details: {} };
    },
  };
}
