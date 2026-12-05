/**
 * The first half of one send: narrow and validate the input, apply the
 * duplicate and reply policies, then spend the barrier. The claim that follows
 * lives in claim.ts; what this half returns is what the publish half
 * delivers.
 */

import { ToolError } from '../../platform/tool-error.ts';
import type { Static } from 'typebox';
import { sameConversation, toConversationId, type ImConversationRef } from '../../platform/im-host/identity.ts';
import type { ImDeliveryTarget } from '../../platform/im-host/policy.ts';
import type { ImMentionRequest, ImOutgoingPart } from '../../platform/im-host/delivery.ts';
import type { InvocationContext } from '../../platform/invocation-context.ts';
import { imageDeliveryState } from '../../store/image-delivery.ts';
import type { SendInputSchema, SendToolInput } from './index.ts';
import { claimSend, rejectDuplicateReply } from './claim.ts';
import { type FileSendSource, namedByType, resolveFileSource } from './files.ts';
import { isDuplicateSend, repeatsLastSend, stopReason, wasRejectedByReplyPolicy } from './guards.ts';
import type { GeneratedPicture, GeneratedPictureRef } from './picture-types.ts';
import { fitControl, type PictureCompression, planPictures, releasePictures } from './photos.ts';
import { recordRejectedSend, recordReplayedSend } from './record.ts';
import {
  completionMention,
  composedTextLimit,
  narrowSendInput,
  type OutgoingFile,
  reportsWireIds,
  resolveOutgoingPart,
  SEND_BARRIER_TEXT,
  SEND_BYPASS_TEXT,
  sendDuplicateText,
  sendRepeatText,
  sendPlatform,
  sentDetails,
  type SendDetails,
  type SendToolEnvironment,
} from './support.ts';

/** Everything one claimed send needs to reach the host and be recorded. */
export type PreparedSend = {
  readonly target: ImDeliveryTarget;
  readonly targetConversationId: bigint;
  readonly send: SendToolInput;
  readonly textPart: ImOutgoingPart | undefined;
  readonly stickerFileId: string | undefined;
  /** The pictures as they will be published: a smaller copy where the host needs one, the original otherwise. */
  readonly generationPictures: readonly GeneratedPicture[] | undefined;
  readonly files: readonly OutgoingFile[] | undefined;
  readonly composedText: string;
  readonly mention: ImMentionRequest | null;
  readonly completion: InvocationContext['completion'];
  readonly toolId: bigint;
  readonly sendId: bigint;
};

/** A send either finished as a replay, or carries what the host must publish. */
export type PreparedOutcome =
  | { readonly kind: 'replay'; readonly result: { content: { type: 'text'; text: string }[]; details: SendDetails } }
  | { readonly kind: 'ready'; readonly prepared: PreparedSend };

export async function prepareSend(
  environment: SendToolEnvironment,
  mentionedTasks: Set<bigint>,
  toolCallId: string,
  input: Static<typeof SendInputSchema>,
  signal: AbortSignal | undefined,
  options: { readonly barrier: boolean },
): Promise<PreparedOutcome> {
  const { barrier } = options;
  const narrowed = narrowSendInput(input);
  if ('problem' in narrowed) {
    recordRejectedSend(environment, toolCallId, input, 'send_input_invalid');
    throw new ToolError(`send input does not match its kind: ${narrowed.problem}`);
  }
  const { send } = narrowed;
  const replyTarget =
    send.reply_to_message_id === undefined
      ? undefined
      : environment.capabilities.resolveReplyTarget(send.reply_to_message_id);
  if (send.reply_to_message_id !== undefined && replyTarget === undefined) {
    recordRejectedSend(environment, toolCallId, input, 'reply_not_visible');
    throw new ToolError('reply_to_message_id is not visible in this conversation context');
  }
  const targetConversationId = replyTarget?.conversationId ?? environment.context.conversationId;
  const targetThreadId = replyTarget?.threadId ?? environment.context.threadId;
  const completion = environment.context.completion;
  const targetConversation: ImConversationRef = {
    ...environment.conversation,
    id: toConversationId(targetConversationId),
    topicId: targetThreadId === 0n ? null : targetThreadId,
  };
  // The host has to be the one this conversation belongs to. A missing or
  // mismatched pair means no host was built for it, and guessing one would
  // publish into a place nobody asked for.
  if (environment.host.host !== environment.conversation.host) {
    recordRejectedSend(environment, toolCallId, input, 'host_not_supported');
    throw new Error(`no "${environment.conversation.host}" host is bound to this conversation`);
  }
  // A reply may address another conversation only where the host allows it:
  // Telegram replies into another topic, a room publishes into itself alone.
  if (
    targetConversationId !== environment.context.conversationId &&
    !sameConversation(targetConversation, environment.conversation) &&
    !environment.host.delivery.crossConversationTargets
  ) {
    recordRejectedSend(environment, toolCallId, input, 'reply_target_other_room');
    throw new ToolError('reply_to_message_id belongs to another conversation this host cannot reach');
  }
  const target: ImDeliveryTarget = {
    conversation: targetConversation,
    policy: environment.host.policy(targetConversation),
  };
  let mention: ImMentionRequest | null = null;
  if (send.kind === 'text' && completion !== null && !mentionedTasks.has(completion.taskId)) {
    mention = completionMention(completion);
  }
  const textPart: ImOutgoingPart | undefined =
    send.kind === 'text'
      ? {
          kind: 'text',
          text: send.text,
          ...(send.parse_mode !== undefined ? { markup: 'markdown_v2' as const } : {}),
          ...(mention === null ? {} : { mention }),
        }
      : undefined;
  const composedText =
    textPart === undefined
      ? ''
      : (environment.host.delivery.compose(textPart, target.policy.delivery).text ?? textPart.text);
  if (textPart !== undefined) {
    // The host owns mention rendering, so the size and shape checks must look
    // at what it will actually put on the wire, prefix included.
    const textLimit = composedTextLimit(environment, target.policy.delivery);
    if (textLimit !== undefined && composedText.length > textLimit) {
      recordRejectedSend(environment, toolCallId, input, 'send_text_too_long');
      throw new ToolError(`text length ${composedText.length} exceeds the configured limit of ${textLimit} characters`);
    }
    if (environment.disallowBlankLines && /\n[ \t]*\n/.test(composedText)) {
      recordRejectedSend(environment, toolCallId, input, 'send_blank_lines');
      throw new ToolError('text must not contain blank lines; separate paragraphs with single newlines');
    }
  }
  const stickerFileId =
    send.kind === 'sticker' ? environment.capabilities.resolveStickerRef(send.sticker_ref) : undefined;
  if (send.kind === 'sticker' && stickerFileId === undefined) {
    recordRejectedSend(environment, toolCallId, input, 'sticker_ref_not_authorized');
    throw new ToolError('sticker_ref is not authorized in this conversation context');
  }
  let resolvedPictures: readonly GeneratedPictureRef[] | undefined;
  try {
    resolvedPictures =
      send.kind === 'image'
        ? environment.imageGeneration
            ?.resolve(send.image_generation_id, environment.context.conversationId)
            ?.map(namedByType)
        : undefined;
  } catch {
    recordRejectedSend(environment, toolCallId, input, 'image_generation_unavailable');
    throw new ToolError('image_generation_unavailable: generated output files could not be read');
  }
  const generationPictures =
    send.kind === 'image' ? (resolvedPictures === undefined ? [] : resolvedPictures) : undefined;
  if (send.kind === 'image' && resolvedPictures === undefined) {
    recordRejectedSend(environment, toolCallId, input, 'image_generation_not_authorized');
    throw new ToolError(
      'image_generation_id does not name a finished generation of this conversation; use ids from tool results or receipts here',
    );
  }
  if (send.kind === 'image' && (generationPictures?.length ?? 0) === 0) {
    recordRejectedSend(environment, toolCallId, input, 'image_generation_no_outputs');
    throw new ToolError('that generation produced no pictures to send');
  }
  const captionLimit = target.policy.delivery.maxCaptionLength;
  if ((send.kind === 'image' || send.kind === 'file') && (send.text?.length ?? 0) > captionLimit) {
    recordRejectedSend(environment, toolCallId, input, 'send_caption_too_long');
    throw new ToolError(`${send.kind} caption must not exceed ${captionLimit} characters`);
  }
  // Reading a file may download it, so every check below runs after the wait,
  // the barrier included.
  let fileSource: Exclude<FileSendSource, { errorCode: string }> | undefined;
  if (send.kind === 'file') {
    const source = await resolveFileSource(environment, send, signal);
    if ('errorCode' in source) {
      recordRejectedSend(environment, toolCallId, input, source.errorCode);
      throw new ToolError(source.message);
    }
    fileSource = source;
  }
  // A cancelled or expired run must not start a side effect: the model may
  // have queued this call before the abort or deadline landed.
  if (signal?.aborted === true || Date.now() >= environment.deadline) {
    const errorCode = signal?.aborted === true ? 'aborted' : 'deadline_exceeded';
    recordRejectedSend(environment, toolCallId, input, errorCode);
    throw new ToolError(`Not sent: ${errorCode}`);
  }
  // The decision is made from the ledger as it stands, in one synchronous step up to the claim; a picture
  // that has to be re-encoded sends it round again once its fit has settled.
  for (;;) {
    let pictures = generationPictures;
    if (send.kind === 'image' && pictures !== undefined) {
      if (send.resend === true && (completion !== null || environment.context.callerUserId === null)) {
        recordRejectedSend(environment, toolCallId, input, 'image_resend_requires_user');
        throw new ToolError('resend:true requires an explicit new user request, not a completion receipt');
      }
      const delivery = imageDeliveryState(environment.store.orm, targetConversationId, send.image_generation_id);
      // A prior uncertain attempt is not permission to try again, even when a
      // model asks for a resend. The user must resolve that outcome first.
      if (delivery.unknownAssets || pictures.some((picture) => delivery.uncertain.has(picture.assetId))) {
        recordRejectedSend(environment, toolCallId, input, 'image_delivery_unknown');
        throw new ToolError('An earlier image delivery is pending or has an unknown outcome; do not resend blindly');
      }
      if (send.resend !== true) {
        const messageIds = [
          ...new Set(
            pictures.flatMap((picture) => {
              const messageId = delivery.delivered.get(picture.assetId);
              return messageId === undefined ? [] : [messageId];
            }),
          ),
        ];
        const firstMessageId = messageIds[0];
        pictures = pictures.filter((picture) => !delivery.delivered.has(picture.assetId));
        if (pictures.length === 0 && firstMessageId !== undefined) {
          const text = reportsWireIds(environment.host)
            ? `Images already delivered; ${sendPlatform(environment.host)} delivery message(s): ${messageIds.join(', ')}. No new message was sent.`
            : `Images already delivered; message(s): ${messageIds.join(', ')}. No new message was sent.`;
          recordReplayedSend(environment, toolCallId, send, text);
          return {
            kind: 'replay',
            result: {
              content: [{ type: 'text', text }],
              details: sentDetails(environment.host, firstMessageId, true),
            },
          };
        }
      }
    }
    // Tools run sequentially within one invocation, so this check needs no
    // transaction: no other send of the same run can land in between.
    if (isDuplicateSend(environment, send)) {
      recordRejectedSend(environment, toolCallId, input, 'send_duplicate');
      environment.duplicateSendGuard?.onRejected();
      throw new ToolError(sendDuplicateText(sendPlatform(environment.host)));
    }
    // The reply policy's "do not bypass a rejection by omitting or changing
    // reply_to_message_id" is enforced: rejected content stays unsendable for
    // the rest of this run, whichever target the retry aims at.
    if (wasRejectedByReplyPolicy(environment, send)) {
      recordRejectedSend(environment, toolCallId, input, 'send_bypass');
      environment.duplicateSendGuard?.onRejected();
      throw new ToolError(SEND_BYPASS_TEXT);
    }
    if (repeatsLastSend(environment, send)) {
      recordRejectedSend(environment, toolCallId, input, 'send_duplicate');
      environment.duplicateSendGuard?.onRejected();
      throw new ToolError(sendRepeatText(sendPlatform(environment.host)));
    }
    // Reject known duplicates before spending the barrier. The barrier commits
    // bucket attachments before queueing them in memory, so it must run outside
    // the send transaction: a later audit failure must not undo those attachments.
    const duplicate = rejectDuplicateReply(environment, toolCallId, input, send, targetConversationId);
    if (duplicate !== undefined) {
      throw new ToolError(duplicate.error);
    }
    // Pictures are fitted to the host's photo budget before anything is claimed
    // or checked against the wire, so every later check sees the bytes that will
    // be published. A picture that needs re-encoding is waited for here, then the
    // whole decision is made again from the ledger: the ledger check and the claim
    // below must stay in one synchronous step, so a send never waits between them.
    // The barrier below still comes last, after the wait.
    let sending: readonly GeneratedPicture[] | undefined;
    let compressed: readonly PictureCompression[] = [];
    // What this send holds in the picture memo; dropped once the send is claimed or has failed for good.
    const heldAssets = pictures?.map((picture) => picture.assetId) ?? fileSource?.audit.asset_ids ?? [];
    const stopHere: (reason: 'aborted' | 'deadline_exceeded') => never = (reason) => {
      releasePictures(environment, heldAssets);
      recordRejectedSend(environment, toolCallId, input, reason);
      throw new ToolError(`Not sent: ${reason}`);
    };
    if (send.kind === 'image' && pictures !== undefined) {
      const plan = planPictures(environment, target.policy.delivery, pictures, fitControl(environment, signal));
      if (plan.kind === 'pending') {
        await plan.settled;
        const stopped = stopReason(environment, signal);
        if (stopped !== undefined) {
          stopHere(stopped);
        }
        continue;
      }
      if (plan.fitted.kind === 'stopped') {
        stopHere(plan.fitted.reason);
      }
      if (plan.fitted.kind === 'refused') {
        releasePictures(environment, heldAssets);
        recordRejectedSend(environment, toolCallId, input, plan.fitted.code);
        throw new ToolError(plan.fitted.message);
      }
      sending = plan.fitted.pictures;
      compressed = plan.fitted.compressed;
    }
    // What the host would refuse from the part alone (a file over its limit, too
    // many attachments, an oversized request) is refused here, before the claim:
    // the refusal costs no send, no host row and no message number, like the
    // picture refusals above and like `send_reply`'s pre-check. A file that only
    // exists after its download (an `image_ref`) has been read by this point too,
    // so its bytes are measured as well; only `send_reply`'s pre-check leaves such
    // a file to its part's own turn.
    if (send.kind === 'image' || send.kind === 'file') {
      const refusal = environment.host.delivery.validate?.(
        resolveOutgoingPart({
          textPart: undefined,
          stickerFileId: undefined,
          generationPictures: sending,
          files: fileSource?.files,
          send,
        }),
      );
      if (refusal !== undefined) {
        releasePictures(environment, heldAssets);
        recordRejectedSend(environment, toolCallId, input, refusal.code);
        throw new ToolError(`Not sent: ${refusal.code}. ${refusal.description}`);
      }
    }
    if (barrier && environment.holdForNewMessages?.() === true) {
      recordRejectedSend(environment, toolCallId, input, 'send_barrier');
      throw new ToolError(SEND_BARRIER_TEXT);
    }
    const pending = claimSend(
      environment,
      toolCallId,
      input,
      send,
      targetConversationId,
      sending,
      compressed,
      fileSource,
    );
    if ('error' in pending) {
      throw new ToolError(pending.error);
    }
    releasePictures(environment, heldAssets);
    return {
      kind: 'ready',
      prepared: {
        target,
        targetConversationId,
        send,
        textPart,
        stickerFileId,
        generationPictures: sending,
        files: fileSource?.files,
        composedText,
        mention,
        completion,
        toolId: pending.toolId,
        sendId: pending.sendId,
      },
    };
  }
}
