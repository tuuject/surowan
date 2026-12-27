import type { AgentTool } from '@earendil-works/pi-agent-core';
import { eq } from 'drizzle-orm';
import Type from 'typebox';
import { hostExecutionProfile } from '../../platform/host-profile.ts';
import { INTERNAL_TOOL_ERROR_CODE, INTERNAL_TOOL_ERROR_TEXT, ToolError } from '../../platform/tool-error.ts';
import { toolCalls } from '../../store/schema/index.ts';
import { finishToolCall, startToolCall } from '../../store/store.ts';
import { recentSendCount } from './guards.ts';
import { releasePictures } from './photos.ts';
import { effectiveEmptyTextStrategy } from './policy.ts';
import { replyPolicyText, textConstraintsText } from './prompts.ts';
import { deliverSend } from './publish.ts';
import { recordRejectedSend, recordSilentSend } from './record.ts';
import { checkReplyParts } from './reply-check.ts';
import {
  type Deliver,
  FULL_SURFACE_TEXT_LENGTH,
  fallbackSentText,
  fillEmptyText,
  isMissingTextSend,
  type SendDetails,
  type SendReplyDetails,
  type SendToolEnvironment,
  sendPlatform,
  sentCountText,
  sentMessagesResult,
  sentReplyDetails,
  silentSendText,
} from './support.ts';

const replyToMessageId = Type.Optional(Type.String({ pattern: '^[1-9][0-9]*$' }));

/** What one message carries on the full surface; `send` and every `send_reply` part share it. */
const sendContentProperties = {
  kind: Type.Optional(Type.Enum({ text: 'text', sticker: 'sticker', image: 'image', file: 'file' })),
  resend: Type.Optional(Type.Boolean()),
  text: Type.Optional(Type.String({ minLength: 1, maxLength: FULL_SURFACE_TEXT_LENGTH })),
  parse_mode: Type.Optional(Type.Literal('MarkdownV2')),
  sticker_ref: Type.Optional(Type.String({ minLength: 1 })),
  image_generation_id: Type.Optional(Type.String({ pattern: '^[0-9a-f-]{36}$' })),
  image_ref: Type.Optional(Type.String({ minLength: 4, maxLength: 80 })),
};

export const SendInputSchema = Type.Object(
  { ...sendContentProperties, reply_to_message_id: replyToMessageId },
  { additionalProperties: false },
);

/**
 * The tools that publish into a conversation; everything else stays private.
 */
export const SEND_TOOL_NAMES: ReadonlySet<string> = new Set(['send', 'send_reply']);

/** Most messages one `send_reply` call may publish. */
export const SEND_REPLY_MAX_PARTS = 4;

export const SendReplyInputSchema = Type.Object(
  {
    parts: Type.Array(Type.Object(sendContentProperties, { additionalProperties: false }), {
      minItems: 2,
      maxItems: SEND_REPLY_MAX_PARTS,
    }),
    reply_to_message_id: replyToMessageId,
  },
  { additionalProperties: false },
);

/**
 * What one message carries on the plain surface: no markup mode and no
 * stickers. The text keeps the ceiling every configuration shares and does not
 * state the platform's own limit: a text over it is refused by the send
 * pipeline, which audits the refusal, instead of failing argument validation
 * before the audit can see it.
 */
const plainContentProperties = {
  kind: Type.Optional(Type.Enum({ text: 'text', image: 'image', file: 'file' })),
  resend: Type.Optional(Type.Boolean()),
  text: Type.Optional(Type.String({ minLength: 1, maxLength: FULL_SURFACE_TEXT_LENGTH })),
  image_generation_id: Type.Optional(Type.String({ pattern: '^[0-9a-f-]{36}$' })),
  image_ref: Type.Optional(Type.String({ minLength: 4, maxLength: 80 })),
};

/**
 * The two send schemas of one host. The full surface is the shared pair above,
 * untouched; the plain one is a subset of it, so the same input type describes
 * both (a field the plain schema omits is never present).
 */
function sendSchemasFor(surface: 'full' | 'plain'): {
  readonly send: typeof SendInputSchema;
  readonly sendReply: typeof SendReplyInputSchema;
} {
  if (surface === 'full') {
    return { send: SendInputSchema, sendReply: SendReplyInputSchema };
  }
  const content = plainContentProperties;
  const send = Type.Object({ ...content, reply_to_message_id: replyToMessageId }, { additionalProperties: false });
  const sendReply = Type.Object(
    {
      parts: Type.Array(Type.Object(content, { additionalProperties: false }), {
        minItems: 2,
        maxItems: SEND_REPLY_MAX_PARTS,
      }),
      reply_to_message_id: replyToMessageId,
    },
    { additionalProperties: false },
  );
  return { send, sendReply } as unknown as { send: typeof SendInputSchema; sendReply: typeof SendReplyInputSchema };
}

export type SendToolInput =
  | {
      readonly kind: 'text';
      readonly text: string;
      readonly parse_mode?: 'MarkdownV2';
      readonly reply_to_message_id?: string;
    }
  | { readonly kind: 'sticker'; readonly sticker_ref: string; readonly reply_to_message_id?: string }
  | {
      readonly kind: 'image';
      readonly image_generation_id: string;
      readonly resend?: boolean;
      readonly text?: string;
      readonly reply_to_message_id?: string;
    }
  | ({ readonly kind: 'file'; readonly text?: string; readonly reply_to_message_id?: string } & (
      | { readonly image_generation_id: string }
      | { readonly image_ref: string }
    ));

/**
 * When a picture may go out as a file. The runtime cannot tell whether a user
 * asked for the original, so the rule binds the model and nothing else does.
 * The platform's stickers are a full-surface thing only.
 */
function fileSendText(platform: string, surface: 'full' | 'plain'): string {
  return `kind:file sends pictures uncompressed as files. You MUST use it only when a user explicitly asks for the original picture or for a picture as a file; otherwise you MUST send pictures with kind:image. Set exactly one source: image_generation_id delivers every output of that generation of this conversation at its original quality, and image_ref takes an img_ ref visible in this conversation (a picture you generated resolves to its original outputs; any other picture is sent as ${platform} stored it${surface === 'full' ? ', and stickers are refused' : ''}). text is an optional caption.`;
}

/** What the send tools of one host are called and say, derived from its profile. */
function sendSurfaceOf(environment: SendToolEnvironment) {
  const profile = hostExecutionProfile(environment.host.host);
  const policy = environment.host.policy(environment.conversation).delivery;
  return {
    surface: profile.sendSurface,
    platform: profile.wording.platform,
    policy,
    schemas: sendSchemasFor(profile.sendSurface),
  };
}

export function createSendTool(environment: SendToolEnvironment): AgentTool<typeof SendInputSchema, SendDetails> {
  return createSendTools(environment).send;
}

/**
 * `send` and `send_reply` over one delivery pipeline, so a completion mention
 * is added once per task whichever tool publishes first.
 */
export function createSendTools(environment: SendToolEnvironment): {
  readonly send: AgentTool<typeof SendInputSchema, SendDetails>;
  readonly sendReply: AgentTool<typeof SendReplyInputSchema, SendReplyDetails>;
} {
  const mentionedTasks = new Set<bigint>();
  const { surface, platform, policy, schemas } = sendSurfaceOf(environment);
  const replyPolicy = replyPolicyText(environment);
  const textConstraints = textConstraintsText(environment, policy);
  const deliver: Deliver = (toolCallId, input, signal, options) =>
    deliverSend(environment, mentionedTasks, toolCallId, input, signal, options);
  const full = surface === 'full';
  const send: AgentTool<typeof SendInputSchema, SendDetails> = {
    name: 'send',
    label: `Send to ${platform}`,
    description: `Publish exactly one user-visible ${platform} message${full ? ' or sticker' : ''}. You MUST NOT use it to answer history-only content or to publish private reasoning. Keep the message concise and self-contained. ${full ? 'For text, kind MAY be omitted; omit parse_mode for plain text, or set parse_mode to MarkdownV2 only when the text is correctly escaped.' : `For text, kind MAY be omitted; the text goes out exactly as written, and ${platform} renders its own Markdown from it.`} ${textConstraints} For generated images, use kind:image with image_generation_id from this conversation. Already delivered outputs are not sent again; a replayed result reports the earlier delivery, not a new message. You MAY set resend:true only when a new user message explicitly asks to resend those pictures, and MUST NOT set it just to handle a completion receipt or retry an unknown outcome. ${fileSendText(platform, surface)} ${full ? 'For a sticker, kind MUST be sticker and sticker_ref MUST be a stk_ value returned by the search_stickers capability (via execute); img_ refs MUST NOT be sent as stickers. ' : ''}You MUST set reply_to_message_id only to a message visible in this conversation, preferring the relevant new message; when several separate discussions are active, you SHOULD set it on every message so each reply is visibly attached to the one it answers. ${replyPolicy} Success means ${platform} accepted the send; if the tool fails or reports an unknown outcome, you MUST NOT claim it was sent and MUST NOT blindly retry. One batch of new messages MAY hold several separate discussions among different people: keep one message to one discussion, calling send once per discussion you choose to answer rather than merging unrelated discussions into a single message. You SHOULD NOT split one answer across several send calls: when one answer reads better as a few short consecutive messages, or pairs ${full ? 'a sticker or generated picture' : 'a generated picture'} with text, you SHOULD use send_reply once instead. Repeated sends are rate limited per chat.`,
    parameters: schemas.send,
    executionMode: 'sequential',
    execute: async (toolCallId, input, signal) => {
      const strategy = effectiveEmptyTextStrategy(environment);
      if (strategy === 'silent_success' && isMissingTextSend(input)) {
        const text = silentSendText(platform);
        recordSilentSend(environment, toolCallId, input, text);
        environment.onSendOutcome?.('silent');
        return { content: [{ type: 'text', text }], details: {} };
      }
      const filled = strategy === 'random_text' ? fillEmptyText(input, environment.emptyTextFallback) : input;
      const result = await deliver(toolCallId, filled, signal, { barrier: true });
      if (filled === input || filled.text === undefined) {
        return result;
      }
      const note = fallbackSentText(filled.text);
      return { ...result, content: result.content.map((part) => ({ ...part, text: `${part.text}${note}` })) };
    },
  };
  return { send, sendReply: createSendReplyTool(environment, deliver, textConstraints, replyPolicy) };
}

/**
 * One reply as several consecutive messages. Every part is checked before the
 * first goes out, so a predictable rejection never leaves half a reply; each
 * part then runs the whole `send` pipeline as its own audited call
 * (`<tool_call_id>:<n>`). Only the first part carries the reply target and
 * meets the send barrier: once it is out, the rest follow it back to back.
 */
export function createSendReplyTool(
  environment: SendToolEnvironment,
  deliver: Deliver,
  textConstraints: string,
  replyPolicy: string,
): AgentTool<typeof SendReplyInputSchema, SendReplyDetails> {
  const { surface, platform, schemas } = sendSurfaceOf(environment);
  const full = surface === 'full';
  const sendReply: AgentTool<typeof SendReplyInputSchema, SendReplyDetails> = {
    name: 'send_reply',
    label: `Send a multi-part reply to ${platform}`,
    description: `Publish one reply as 2 to ${SEND_REPLY_MAX_PARTS} consecutive ${platform} messages, sent in the listed order: for example ${full ? 'a sticker and then text, a generated picture' : 'a generated picture'} and then its explanation, or a medium-length answer that reads more naturally as a few short messages. You SHOULD use send for a single message; you MUST NOT pad an answer into parts, and MUST NOT use send_reply to merge separate discussions (answer each with its own send). Each part is one message with the same fields as send: ${full ? 'text (kind MAY be omitted, optional parse_mode), kind:sticker with a stk_ sticker_ref, kind:image' : 'text (kind MAY be omitted), kind:image'} with image_generation_id and an optional caption in text, or kind:file under the same rule as send. ${textConstraints} reply_to_message_id applies to the first part only; the later parts follow it without a reply. ${replyPolicy} Every part is checked before anything is sent, so a rejection means nothing went out. Once the first part is out the rest follow without waiting for new messages. If a later part fails, the earlier ones stay published and the error lists them: you MUST NOT send those again. Each part counts against the per-chat send rate limit.`,
    parameters: schemas.sendReply,
    executionMode: 'sequential',
    execute: async (toolCallId, modelInput, signal) => {
      const strategy = effectiveEmptyTextStrategy(environment);
      const parts = modelInput.parts.map((part) =>
        strategy === 'random_text' ? fillEmptyText(part, environment.emptyTextFallback) : part,
      );
      const input = { ...modelInput, parts };
      const skipped = new Set(
        parts.flatMap((part, index) => (strategy === 'silent_success' && isMissingTextSend(part) ? [index] : [])),
      );
      const outgoing = parts.filter((_part, index) => !skipped.has(index));
      const outgoingNumbers = parts.flatMap((_part, index) => (skipped.has(index) ? [] : [index + 1]));
      const reject = (errorCode: string, message: string): never => {
        recordRejectedSend(environment, toolCallId, input, errorCode, 'send_reply');
        throw new ToolError(`Nothing was sent: ${message}`);
      };
      if (input.parts.length < 2 || input.parts.length > SEND_REPLY_MAX_PARTS) {
        reject('send_input_invalid', `send_reply takes 2 to ${SEND_REPLY_MAX_PARTS} parts; use send for one message`);
      }
      if (outgoing.length > 0) {
        if (
          input.reply_to_message_id !== undefined &&
          environment.capabilities.resolveReplyTarget(input.reply_to_message_id) === undefined
        ) {
          reject('reply_not_visible', 'reply_to_message_id is not visible in this conversation context');
        }
        // Every part that will actually go out is checked before the first one
        // is published; a silent part publishes nothing, so it needs no check.
        // The first outgoing part takes the reply target, and rejections keep
        // the model's own part numbers.
        await checkReplyParts(environment, { ...input, parts: outgoing }, reject, outgoingNumbers, signal);
        if (signal?.aborted === true || Date.now() >= environment.deadline) {
          reject(signal?.aborted === true ? 'aborted' : 'deadline_exceeded', 'the run was cancelled or timed out');
        }
        const { sendsPerWindow, windowSeconds } = environment.sendRateLimit;
        if (recentSendCount(environment, new Date()) + outgoing.length > sendsPerWindow) {
          reject(
            'send_rate_limited',
            `${outgoing.length} messages would exceed the send rate limit of ${sendsPerWindow} per ${windowSeconds}s window`,
          );
        }
      }
      const startedAt = performance.now();
      const auditId = startToolCall(
        environment.store.orm,
        environment.context.invocationId,
        toolCallId,
        'send_reply',
        JSON.stringify(input),
        outgoing.length > 0,
      );
      const sent: string[] = [];
      const sentNumbers: number[] = [];
      const silentNotes: string[] = [];
      for (const [index, part] of input.parts.entries()) {
        const partCallId = `${toolCallId}:${index + 1}`;
        if (skipped.has(index)) {
          const text = silentSendText(platform, index + 1);
          recordSilentSend(environment, partCallId, part, text);
          silentNotes.push(` ${text}`);
          continue;
        }
        const first = sent.length === 0;
        try {
          const result = await deliver(
            partCallId,
            first && input.reply_to_message_id !== undefined
              ? { ...part, reply_to_message_id: input.reply_to_message_id }
              : part,
            signal,
            { barrier: first },
          );
          const detail = result.details;
          const published = detail.telegramMessageId ?? detail.messageId;
          if (published === undefined) {
            throw new Error('the host reported a delivery without a message id');
          }
          sent.push(published);
          sentNumbers.push(index + 1);
        } catch (error) {
          const failed = environment.store.orm
            .select({ errorCode: toolCalls.errorCode })
            .from(toolCalls)
            .where(eq(toolCalls.toolCallId, partCallId))
            .get();
          const expected = error instanceof ToolError;
          finishToolCall(
            environment.store.orm,
            auditId,
            'error',
            sent.length === 0 ? null : sentMessagesResult(environment.host, sent),
            failed?.errorCode ?? (expected ? 'send_error' : INTERNAL_TOOL_ERROR_CODE),
            { startedAt },
          );
          if (sent.length === 0) {
            if (expected) {
              throw new ToolError(`Nothing was sent: part ${index + 1} failed. ${error.message}`, {
                cause: error.cause,
              });
            }
            throw error;
          }
          const reason = expected ? error.message : INTERNAL_TOOL_ERROR_TEXT;
          // A silent part before this one published nothing, so name only
          // the parts that really went out.
          const publishedParts =
            sentNumbers.length === index ? `Parts 1-${index} were` : `Part(s) ${sentNumbers.join(', ')} were`;
          const rest = input.parts.length - index - 1;
          throw new ToolError(
            `${publishedParts} published as ${platform} messages ${sent.join(', ')}; do not send them again. Part ${index + 1} failed: ${reason}${rest > 0 ? ` The remaining ${rest} part(s) were not attempted.` : ''}`,
            { cause: expected ? error.cause : error },
          );
        }
      }
      // One call is one breaker step: a reply whose parts were all silent
      // counts once, and one with any published part was already reset by it.
      if (sent.length === 0) {
        environment.onSendOutcome?.('silent');
      }
      const fallbackNotes =
        strategy === 'random_text'
          ? parts.flatMap((part, index) =>
              part === modelInput.parts[index] || part.text === undefined
                ? []
                : [fallbackSentText(part.text, index + 1)],
            )
          : [];
      const notes = fallbackNotes.length > 0 ? fallbackNotes.join('') : silentNotes.join('');
      const text =
        sent.length === 0
          ? `Handled without sending: no ${sendPlatform(environment.host)} messages were published.${silentNotes.join('')}`
          : `${sentCountText(environment.host, sent.length, sent)}${notes}`;
      finishToolCall(
        environment.store.orm,
        auditId,
        'success',
        sent.length === 0 ? text : `${sentMessagesResult(environment.host, sent)}${notes}`,
        null,
        { startedAt },
      );
      return {
        content: [{ type: 'text', text }],
        details: sent.length === 0 ? {} : sentReplyDetails(environment.host, sent),
      };
    },
  };
  return {
    ...sendReply,
    // A reply that was checked but never fully delivered must not leave its pictures behind:
    // each part that was claimed already dropped its own, and this drops the rest.
    execute: async (...args: Parameters<typeof sendReply.execute>) => {
      try {
        return await sendReply.execute(...args);
      } finally {
        releasePictures(environment);
      }
    },
  };
}
