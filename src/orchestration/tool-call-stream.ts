import { randomUUID } from 'node:crypto';
import type { AssistantMessage, AssistantMessageEvent, ToolCall } from '@earendil-works/pi-ai';
import { AssistantMessageEventStream } from '@earendil-works/pi-ai/utils/event-stream';

export type RecordToolCallOrigin = (id: string, providerId: string) => void;

/**
 * Pi publishes partial events and uses result() for the message it executes and
 * persists. Keep both views on the same IDs without mutating provider messages.
 */
export class RuntimeToolCallStream extends AssistantMessageEventStream {
  readonly #source: AssistantMessageEventStream;
  readonly #ids = new Map<number, string>();
  readonly #result: Promise<AssistantMessage>;

  constructor(source: AssistantMessageEventStream, recordOrigin?: RecordToolCallOrigin) {
    super();
    this.#source = source;
    this.#result = source.result().then((message) => this.#rewriteMessage(message, recordOrigin));
  }

  override result(): Promise<AssistantMessage> {
    return this.#result;
  }

  override async *[Symbol.asyncIterator](): AsyncGenerator<AssistantMessageEvent> {
    for await (const event of this.#source) {
      switch (event.type) {
        case 'done':
          yield { ...event, message: await this.#result };
          break;
        case 'error':
          yield { ...event, error: await this.#result };
          break;
        case 'toolcall_end':
          yield {
            ...event,
            partial: this.#rewriteMessage(event.partial),
            toolCall: this.#rewriteCall(event.toolCall, event.contentIndex),
          };
          break;
        default:
          yield { ...event, partial: this.#rewriteMessage(event.partial) };
      }
    }
  }

  #rewriteMessage(message: AssistantMessage, recordOrigin?: RecordToolCallOrigin): AssistantMessage {
    return {
      ...message,
      content: message.content.map((block, index) =>
        block.type === 'toolCall' ? this.#rewriteCall(block, index, recordOrigin) : block,
      ),
    };
  }

  #rewriteCall(call: ToolCall, index: number, recordOrigin?: RecordToolCallOrigin): ToolCall {
    // The content slot is stable even if the provider fills in the ID later
    // or uses the same ID for other calls in this response.
    let id = this.#ids.get(index);
    if (id === undefined) {
      id = `surowan_${randomUUID().replaceAll('-', '')}`;
      this.#ids.set(index, id);
    }
    recordOrigin?.(id, call.id);
    return { ...call, id };
  }
}
