/**
 * Shared invocation-context value types. This is a leaf module: it must not
 * import any other src module — the exceptions are the type-only `HostKind`
 * and `ChatLanguage` imports below, erased at build — because context-builder,
 * memory, and every tool boundary depend on these types.
 */

import type { ChatLanguage } from './chat-language.ts';
import type { HostKind } from './im-host/identity.ts';

// ── JSON value types (leaf, shared by store and plugins) ───────────

/** Serializable JSON values that survive TypeBox + JSON.stringify round-trips. */
export type JsonValue = string | number | boolean | null | JsonValue[] | { readonly [key: string]: JsonValue };

/** Delivery policy frozen at task creation, consumed when the receipt is injected. */
export interface DeliveryPolicy {
  readonly bypassDailyBudget: boolean;
  readonly mentionUser?:
    | {
        readonly userId: bigint;
        readonly displayName: string;
      }
    | undefined;
}

/**
 * Completion receipt currently being handled by the agent (one receipt per round).
 * `progress` is a report on a task that has not delivered its result yet; the
 * other statuses are final.
 */
export interface CompletionContext {
  readonly taskId: bigint;
  readonly pluginId: string;
  readonly payload: JsonValue;
  readonly status: 'completed' | 'failed' | 'cancelled' | 'progress';
  readonly resultJson?: JsonValue;
  readonly errorJson?: JsonValue;
  readonly delivery: DeliveryPolicy;
}

// ── Invocation context ────────────────────────────────────────────

export interface ReplyTarget {
  readonly conversationId: bigint;
  readonly threadId: bigint;
}
export interface DirectImage {
  readonly mediaId: bigint;
  readonly imageRef: string;
}
export interface VisibleSender {
  readonly userId: bigint;
  readonly displayName: string;
  readonly username: string | null;
}

/**
 * Per-invocation record of Memo details the model has read. A write capability
 * compares the current `updated_at` with the recorded value, so an Admin edit
 * invalidates the read.
 */
export interface MemoReadState {
  markRead(id: string, updatedAt: string): void;
  isRead(id: string, updatedAt: string): boolean;
  forget(id: string): void;
}

/** For validation and previews outside any invocation; authorizes no writes. */
export const noMemoReads: MemoReadState = {
  markRead: () => undefined,
  isRead: () => false,
  forget: () => undefined,
};

/**
 * Resolves capability references (`img_`, `stk_`, `reply:<message id>`) for the
 * Conversation Context currently running. References live in the context with a
 * TTL, so a ref quoted in retained history keeps working across invocations and
 * stops working once its message is evicted. A ref never resolves outside the
 * context that minted it.
 */
export interface CapabilityRefResolver {
  resolveMedia(ref: string): bigint | undefined;
  resolveStickerRef(ref: string): string | undefined;
  /**
   * Resolve a model-visible reply ref. The ref is opaque: its shape is the
   * host's, and authorization is the target recorded when it was registered.
   */
  resolveReplyTarget(ref: string): ReplyTarget | undefined;
  /** Authorizes one sticker file for the rest of the context's reference TTL. */
  registerStickerRef(stickerFileId: string): string;
  /**
   * Authorizes one stored media row for the rest of the context's reference
   * TTL, reusing its existing token when it has one. Only a tool that already
   * proved the media belongs to this Chat may call it.
   */
  registerMediaRef(mediaId: bigint): string;
}

/** Resolver for contexts that authorize nothing (registry validation, previews). */
export function unavailableCapabilities(): CapabilityRefResolver {
  return {
    resolveMedia: () => undefined,
    resolveStickerRef: () => undefined,
    resolveReplyTarget: () => undefined,
    registerStickerRef: () => {
      throw new Error('Sticker authorization is unavailable outside a running conversation context');
    },
    registerMediaRef: () => {
      throw new Error('Media authorization is unavailable outside a running conversation context');
    },
  };
}

export interface InvocationContext {
  readonly invocationId: bigint;
  readonly conversationId: bigint;
  /**
   * The host this invocation runs for. A Telegram-only capability must check
   * it before reading `hostChatId` as a Telegram chat id.
   */
  readonly hostKind: HostKind;
  /** The Chat's language resolved once with the invocation policy. */
  readonly language: ChatLanguage;
  /**
   * The host's own chat id (`chats.host_chat_id`): the Telegram chat id for
   * Telegram, `null` for a host that addresses its chats internally.
   */
  readonly hostChatId: bigint | null;
  /** Internal `chats.id`; Memo Pad and blob ownership use this, never the platform id. */
  readonly internalChatId: bigint;
  readonly threadId: bigint;
  readonly systemPrompt: string;
  readonly userPrompt: string;
  readonly directImages: readonly DirectImage[];
  readonly visibleSenders: ReadonlyMap<string, VisibleSender>;
  readonly callerUserId: bigint | null;
  readonly completion: CompletionContext | null;
  readonly omittedNewMessages: number;
  readonly memoReads: MemoReadState;
}

/**
 * Mutable context for one running invocation.
 *
 * Tools capture this object once and read it at call time, so each injected
 * batch refreshes the parts that grow with the conversation (visible senders,
 * direct images, the newest caller) instead of forcing a tool rebuild that the
 * agent loop would not pick up mid-run anyway.
 */
export class InvocationContextState implements InvocationContext {
  readonly invocationId: bigint;
  readonly conversationId: bigint;
  readonly hostKind: HostKind;
  readonly language: ChatLanguage;
  readonly hostChatId: bigint | null;
  readonly internalChatId: bigint;
  readonly threadId: bigint;
  readonly memoReads: MemoReadState;
  #systemPrompt = '';
  #userPrompt = '';
  #directImages: DirectImage[] = [];
  #visibleSenders = new Map<string, VisibleSender>();
  #callerUserId: bigint | null = null;
  #completion: CompletionContext | null = null;
  #omittedNewMessages = 0;

  constructor(identity: {
    readonly invocationId: bigint;
    readonly conversationId: bigint;
    readonly hostKind: HostKind;
    readonly language: ChatLanguage;
    readonly hostChatId: bigint | null;
    readonly internalChatId: bigint;
    readonly threadId: bigint;
    readonly completion: CompletionContext | null;
  }) {
    this.invocationId = identity.invocationId;
    this.conversationId = identity.conversationId;
    this.hostKind = identity.hostKind;
    this.language = identity.language;
    this.hostChatId = identity.hostChatId;
    this.internalChatId = identity.internalChatId;
    this.threadId = identity.threadId;
    this.#completion = identity.completion;
    const reads = new Map<string, string>();
    this.memoReads = {
      markRead: (id, updatedAt) => {
        reads.set(id, updatedAt);
      },
      isRead: (id, updatedAt) => reads.get(id) === updatedAt,
      forget: (id) => {
        reads.delete(id);
      },
    };
  }

  get systemPrompt(): string {
    return this.#systemPrompt;
  }
  get userPrompt(): string {
    return this.#userPrompt;
  }
  get directImages(): readonly DirectImage[] {
    return this.#directImages;
  }
  get visibleSenders(): ReadonlyMap<string, VisibleSender> {
    return this.#visibleSenders;
  }
  get callerUserId(): bigint | null {
    return this.#callerUserId;
  }
  get completion(): CompletionContext | null {
    return this.#completion;
  }
  get omittedNewMessages(): number {
    return this.#omittedNewMessages;
  }

  setSystemPrompt(systemPrompt: string): void {
    this.#systemPrompt = systemPrompt;
  }

  /** Applies one injected batch: the newest state wins, senders accumulate. */
  applyInjection(injection: {
    readonly callerUserId: bigint | null;
    readonly completion: CompletionContext | null;
    readonly directImages: readonly DirectImage[];
    readonly omittedNewMessages: number;
    readonly text: string;
    readonly visibleSenders: readonly VisibleSender[];
  }): void {
    this.#userPrompt = injection.text;
    this.#directImages = [...injection.directImages];
    this.#omittedNewMessages = injection.omittedNewMessages;
    this.#completion = injection.completion;
    // A completion is not a new user request and must not inherit the previous
    // speaker's authority to inspect or cancel their tasks.
    if (injection.completion !== null || injection.callerUserId !== null) {
      this.#callerUserId = injection.callerUserId;
    }
    for (const sender of injection.visibleSenders) {
      this.#visibleSenders.set(sender.userId.toString(), sender);
    }
  }

  finishCompletion(): void {
    this.#completion = null;
  }

  /** Drops state for messages that no longer exist in the retained segment. */
  retainVisibleSenders(senders: readonly VisibleSender[]): void {
    this.#visibleSenders = new Map(senders.map((sender) => [sender.userId.toString(), sender]));
  }

  /** Recomputes the trusted caller after history was collected. */
  setCallerUserId(callerUserId: bigint | null): void {
    this.#callerUserId = this.#completion === null ? callerUserId : null;
  }
}

/** Neutral context for registry-time tool validation, outside any invocation. */
export function previewContext(hostKind: HostKind): InvocationContext {
  return {
    invocationId: 0n,
    conversationId: 0n,
    hostKind,
    language: 'zh-CN',
    hostChatId: null,
    internalChatId: 0n,
    threadId: 0n,
    systemPrompt: '',
    userPrompt: '',
    directImages: [],
    visibleSenders: new Map(),
    callerUserId: null,
    completion: null,
    omittedNewMessages: 0,
    memoReads: noMemoReads,
  };
}
