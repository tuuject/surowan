/**
 * The loopback upstream every spec's provider points at.
 *
 * It answers `/v1/models` (discovery must never reach the network and the
 * key/header assertions only hold when the request lands here) and
 * `/v1/chat/completions` (health checks and the dictionary merge share it; each
 * caller's request is identified by the model id it asks for). A mouthpiece
 * draft runs on the agent model and is recognised by its system prompt.
 */
import type { ServerType } from '@hono/node-server';
import { startFixtureServer } from '../../../test/helpers.ts';
import { requestedDocsSeed } from './docs-locale.ts';
import {
  E2E_ACCEPTED_RELAY_KEYS,
  E2E_HEALTH_CHATTY_MODEL,
  E2E_HEALTH_FAIL_MODEL,
  E2E_HEALTH_OK_2_MODEL,
  E2E_HEALTH_OK_MODEL,
  E2E_HEALTH_PROMPT,
  E2E_MCP_DESCRIPTION_DRAFT,
  E2E_MERGE_MODEL,
  E2E_MERGE_SUGGESTION,
  E2E_RELAY_DISCOVERED_MODELS,
} from './models-fixture.ts';

/**
 * Every chat-completion request the fixture upstream served (the health-check
 * calls), plus rejection, concurrency and in-flight counters. Exposed to the
 * specs via `GET /__e2e/relay-stats` so they can assert what actually left the
 * process: one request per click, a batch capped at three in flight, the
 * exact body Pi sent (single fixed prompt, no system message, no tools), and
 * that a real client disconnect (request signal abort) frees the slot instead
 * of waiting for the canned delay to expire.
 */
interface RelayChatRecord {
  readonly model: string;
  readonly body: Record<string, unknown>;
  /** Set once the fixture observed the peer abort the request before it finished. */
  aborted: boolean;
  /** Set once the fixture's handler reached its end state (response written or torn down). */
  completed: boolean;
}
const relayChatStats = {
  requests: [] as RelayChatRecord[],
  rejected: 0,
  inFlight: 0,
  maxConcurrent: 0,
  aborted: 0,
  completed: 0,
};

/**
 * Upstream latency for every model. It is short on purpose: no assertion may
 * depend on wall-clock timing. Specs that need a request to stay in flight
 * (ordering, concurrency, cancellation) park it with the hold gate below; the
 * delay only keeps a single check observable as in flight for a moment.
 */
const HEALTH_DELAY_MS = 120;

function sleep(ms: number): Promise<void> {
  const { promise, resolve } = Promise.withResolvers<void>();
  setTimeout(resolve, ms);
  return promise;
}

/**
 * The upstream answers per requested model id: `health-ok*` streams the
 * literal `ok`, `health-chatty` streams a different reply, `health-fail`
 * answers HTTP 500, and everything else is unknown.
 */
function healthBehavior(model: string): 'ok' | 'merge' | 'chatty' | 'http-error' | 'unknown' {
  if (model === E2E_HEALTH_OK_MODEL || model === E2E_HEALTH_OK_2_MODEL) {
    return 'ok';
  }
  if (model === E2E_MERGE_MODEL) {
    return 'merge';
  }
  if (model === E2E_HEALTH_CHATTY_MODEL) {
    return 'chatty';
  }
  if (model === E2E_HEALTH_FAIL_MODEL) {
    return 'http-error';
  }
  return 'unknown';
}

/**
 * Test-only response gate. While a model (or all models) is held, arriving
 * health requests are parked before any response bytes: the upstream has not
 * answered yet, for as long as the spec wants. This replaces wall-clock delay
 * races (a 2s stream can complete before a 120ms one is asserted on, or a
 * "cancelled" batch can simply have finished naturally) with explicit
 * hold/release control. A peer disconnect while a request is parked is a real
 * upstream cancel — the fixture observed the connection die before it replied.
 */
const healthGate = {
  all: false,
  models: new Set<string>(),
};
const gateReleaseListeners = new Set<() => void>();

function isHeld(model: string): boolean {
  return healthGate.all || healthGate.models.has(model);
}

/** Resolves once `model` is released; rejects when the peer aborts while parked. */
function waitForRelease(model: string, signal: AbortSignal): Promise<void> {
  const { promise, resolve, reject } = Promise.withResolvers<void>();
  const cleanup = (): void => {
    gateReleaseListeners.delete(listener);
    signal.removeEventListener('abort', onAbort);
  };
  const onAbort = (): void => {
    cleanup();
    reject(signal.reason);
  };
  const listener = (): void => {
    if (!isHeld(model)) {
      cleanup();
      resolve();
    }
  };
  if (signal.aborted) {
    onAbort();
    return promise;
  }
  gateReleaseListeners.add(listener);
  signal.addEventListener('abort', onAbort, { once: true });
  return promise;
}

/** `POST /__e2e/health-gate/release`: let parked requests through again. */
export function releaseHealthGate(model?: string): void {
  if (model === undefined) {
    healthGate.all = false;
    healthGate.models.clear();
  } else {
    healthGate.models.delete(model);
  }
  for (const listener of [...gateReleaseListeners]) {
    listener();
  }
}

/** `POST /__e2e/health-gate/hold`: park one model, or all of them when unnamed. */
export function holdHealthGate(model?: string): void {
  if (model === undefined) {
    healthGate.all = true;
  } else {
    healthGate.models.add(model);
  }
}

/**
 * Enforces the health-check contract at the wire: one user message with the
 * exact fixed prompt, no system role, no tools, streaming, output capped at
 * 128. A violation answers 400 so the check surfaces as an upstream error and
 * the spec fails with a message naming the broken field.
 *
 * The dictionary merge asks the same upstream for a different job (a JSON
 * suggestion with no fixed prompt), so only the health prompt pays this
 * contract; the merge model's request is recorded verbatim instead.
 */
/** The opening line of the docs image-asset extraction's system prompt, which is enough to recognise it. */
const ASSET_EXTRACTION_PROMPT_OPENING = 'You look at one picture from a chat bot administrator';

/**
 * The image-asset extraction is a plain completion whose answer must be JSON.
 * Only the docs suite asks the loopback upstream for it, and only there may the
 * answer be in the documentation language, so it is handled before the health
 * contract (which every other request on this upstream must satisfy).
 */
function docsAssetExtractionReply(body: Record<string, unknown>): string | null {
  const seed = requestedDocsSeed();
  if (seed === null) {
    return null;
  }
  // Only the system message identifies the job: the user turn carries the
  // picture and must never be able to pick an answer.
  const messages = Array.isArray(body.messages) ? body.messages : [];
  const system = messages
    .filter(
      (message) => typeof message === 'object' && message !== null && (message as { role?: unknown }).role === 'system',
    )
    .map((message) => JSON.stringify((message as { content?: unknown }).content ?? ''))
    .join(' ');
  if (!system.includes(ASSET_EXTRACTION_PROMPT_OPENING)) {
    return null;
  }
  return JSON.stringify({ name: seed.images.extractedName, keywords: [...seed.images.extractedKeywords] });
}

/** The opening line of the mouthpiece framing, which is enough to recognise a draft request. */
const MOUTHPIECE_PROMPT_OPENING = '# Mouthpiece draft';
/**
 * Typing this into the page's intent field makes the upstream fail, so the
 * mock panel can show the failed state. Only the operator's own block is read:
 * pasted reference material must not be able to fail the draft.
 */
const MOUTHPIECE_FAIL_MARKER = 'mock:fail';
const OWNER_INTENT_BLOCK = /<owner_intent>\n([\s\S]*?)\n<\/owner_intent>/;
const MOUTHPIECE_DRAFTS = {
  zh: '咱没有腿喵🥺\n不过要是主人抱着平板来，窝就在屏幕上乖乖陪你们逛（）',
  en: "I don't have legs, you know.\nBut if my owner carries the tablet over, I'll be right there on the screen with you.",
} as const;

function messageText(message: unknown): string {
  const content = (message as { content?: unknown } | null)?.content;
  if (Array.isArray(content)) {
    return content
      .map((part) => {
        const text = (part as { text?: unknown } | null)?.text;
        return typeof text === 'string' ? text : '';
      })
      .join('');
  }
  return typeof content === 'string' ? content : JSON.stringify(content ?? '');
}

/** The decoded `<owner_intent>` block, or `''`; block content is one JSON string with `<`/`>` escaped. */
function ownerIntent(user: string): string {
  const literal = OWNER_INTENT_BLOCK.exec(user)?.[1];
  if (literal === undefined) {
    return '';
  }
  try {
    const decoded: unknown = JSON.parse(literal);
    return typeof decoded === 'string' ? decoded : '';
  } catch {
    return '';
  }
}

/**
 * A mouthpiece draft is a plain completion on the agent model, recognised by
 * its system prompt alone. The canned draft follows the request's language;
 * `null` means the request is some other job.
 */
function mouthpieceReply(body: Record<string, unknown>): { readonly draft: string } | 'fail' | null {
  const messages = Array.isArray(body.messages) ? body.messages : [];
  const role = (message: unknown): unknown => (message as { role?: unknown } | null)?.role;
  // Reasoning models receive the system prompt under the `developer` role.
  const system = messages.filter((message) => role(message) === 'system' || role(message) === 'developer');
  if (!system.some((message) => messageText(message).includes(MOUTHPIECE_PROMPT_OPENING))) {
    return null;
  }
  const user = messages
    .filter((message) => role(message) === 'user')
    .map(messageText)
    .join('\n');
  if (ownerIntent(user).includes(MOUTHPIECE_FAIL_MARKER)) {
    return 'fail';
  }
  return { draft: /[\u3400-\u9fff]/.test(user) ? MOUTHPIECE_DRAFTS.zh : MOUTHPIECE_DRAFTS.en };
}

/** The extract call streams like every other completion here; the JSON arrives as the delta. */
function completionStream(model: string, content: string): Response {
  const body = healthSseChunks(model, content).join('');
  return new Response(body, { headers: { 'content-type': 'text/event-stream', 'cache-control': 'no-cache' } });
}

function validateHealthRequest(body: Record<string, unknown>): string | null {
  const model = body.model;
  if (typeof model !== 'string' || model.length === 0) {
    return 'fixture: health request must carry a model id';
  }
  if (model === E2E_MERGE_MODEL) {
    return null;
  }
  if (body.stream !== true) {
    return 'fixture: health request must stream';
  }
  if (body.tools !== undefined) {
    return 'fixture: health request must not carry tools';
  }
  if (body.tool_choice !== undefined) {
    return 'fixture: health request must not carry tool_choice';
  }
  const messages = body.messages;
  if (!Array.isArray(messages) || messages.length !== 1) {
    return 'fixture: health request must carry exactly one message';
  }
  const message = messages[0] as Record<string, unknown> | undefined;
  if (message === undefined || message.role !== 'user') {
    return 'fixture: the only message must have role user';
  }
  if (message.content !== E2E_HEALTH_PROMPT) {
    return 'fixture: the only message must be exactly the fixed health prompt';
  }
  const cap = body.max_tokens ?? body.max_completion_tokens;
  if (cap !== undefined && (typeof cap !== 'number' || !Number.isInteger(cap) || cap > 128)) {
    return 'fixture: the output cap must be an integer <= 128';
  }
  return null;
}

/**
 * The Tool Model serves two admin features: the dictionary merge and the MCP
 * server description draft. The draft is recognised by the opening of its own
 * prompt, which the first user message starts with; matching text anywhere
 * would let a dictionary entry that mentions it be answered as a draft.
 */
const MCP_DESCRIPTION_PROMPT_OPENING = 'You write the description a chat agent reads';

function toolModelReply(body: Record<string, unknown>): string {
  const first = Array.isArray(body.messages) ? (body.messages[0] as { content?: unknown } | undefined) : undefined;
  const content = typeof first?.content === 'string' ? first.content : JSON.stringify(first?.content ?? '');
  const isDraft =
    content.startsWith(MCP_DESCRIPTION_PROMPT_OPENING) ||
    content.startsWith(`[{"type":"text","text":"${MCP_DESCRIPTION_PROMPT_OPENING}`);
  return isDraft ? JSON.stringify({ description: E2E_MCP_DESCRIPTION_DRAFT }) : JSON.stringify(E2E_MERGE_SUGGESTION);
}

/** One OpenAI-style SSE stream with the canned reply, then `data: [DONE]`. */
function healthSseChunks(model: string, content: string): string[] {
  const id = `chatcmpl-e2e-${model}`;
  const created = Math.floor(Date.now() / 1000);
  const chunk = (delta: Record<string, unknown>, finishReason: string | null): string =>
    `data: ${JSON.stringify({
      id,
      object: 'chat.completion.chunk',
      created,
      model,
      choices: [{ index: 0, delta, finish_reason: finishReason }],
    })}\n\n`;
  return [
    chunk({ role: 'assistant', content: '' }, null),
    chunk({ content }, null),
    chunk({}, 'stop'),
    'data: [DONE]\n\n',
  ];
}

async function handleHealthCompletions(request: Request): Promise<Response> {
  const presented = (request.headers.get('authorization') ?? '').replace(/^Bearer /, '');
  if (!E2E_ACCEPTED_RELAY_KEYS.includes(presented)) {
    return Response.json({ error: { message: 'invalid key' } }, { status: 401 });
  }
  let body: Record<string, unknown>;
  try {
    body = (await request.json()) as Record<string, unknown>;
  } catch {
    return Response.json({ error: { message: 'fixture: request body is not JSON' } }, { status: 400 });
  }
  const extraction = docsAssetExtractionReply(body);
  if (extraction !== null) {
    return completionStream(String(body.model), extraction);
  }
  const mouthpiece = mouthpieceReply(body);
  if (mouthpiece === 'fail') {
    return Response.json({ error: { message: 'fixture upstream failure' } }, { status: 500 });
  }
  if (mouthpiece !== null) {
    return completionStream(String(body.model), mouthpiece.draft);
  }
  const validationError = validateHealthRequest(body);
  if (validationError !== null) {
    relayChatStats.rejected += 1;
    return Response.json({ error: { message: validationError } }, { status: 400 });
  }
  const model = String(body.model);
  const behavior = healthBehavior(model);
  const record: RelayChatRecord = { model, body, aborted: false, completed: false };
  relayChatStats.requests.push(record);
  if (behavior === 'unknown') {
    return Response.json({ error: { message: `fixture: no canned behavior for model ${model}` } }, { status: 404 });
  }
  // Every canned request counts as in-flight from arrival until its response
  // is written or the peer disconnects — including the HTTP-500 one, so a
  // batch whose slots hold a failing model reports real concurrency.
  relayChatStats.inFlight += 1;
  relayChatStats.maxConcurrent = Math.max(relayChatStats.maxConcurrent, relayChatStats.inFlight);
  const onAbort = (): void => {
    if (!record.aborted) {
      record.aborted = true;
      relayChatStats.aborted += 1;
    }
  };
  if (request.signal.aborted) {
    onAbort();
  } else {
    request.signal.addEventListener('abort', onAbort, { once: true });
  }
  let finished = false;
  const finish = (): void => {
    request.signal.removeEventListener('abort', onAbort);
    if (!finished) {
      finished = true;
      record.completed = true;
      relayChatStats.completed += 1;
      // Defensive clamp: a request torn down after the next spec reset the
      // counters must not push the shared counter below zero.
      relayChatStats.inFlight = Math.max(0, relayChatStats.inFlight - 1);
    }
  };
  try {
    // Test-only gate: while the model is held the upstream has not answered.
    // If the peer disconnects here, that is a real upstream cancel.
    if (isHeld(model)) {
      await waitForRelease(model, request.signal);
    }
    if (behavior === 'http-error') {
      await sleep(HEALTH_DELAY_MS);
      finish();
      return Response.json({ error: { message: 'fixture upstream failure' } }, { status: 500 });
    }
    const content = behavior === 'ok' ? 'ok' : behavior === 'merge' ? toolModelReply(body) : 'hello';
    const stream = new ReadableStream<Uint8Array>({
      async start(controller) {
        try {
          await sleep(HEALTH_DELAY_MS);
          const encoder = new TextEncoder();
          for (const chunk of healthSseChunks(model, content)) {
            controller.enqueue(encoder.encode(chunk));
          }
          controller.close();
        } catch {
          // The client went away mid-stream; nothing more to send.
        } finally {
          finish();
        }
      },
      cancel: finish,
    });
    return new Response(stream, {
      headers: { 'content-type': 'text/event-stream', 'cache-control': 'no-cache' },
    });
  } catch {
    // The peer disconnected while this handler was parked or answering; free
    // the slot without trying to reply into a dead socket.
    finish();
    return Response.json({ error: { message: 'fixture: client disconnected' } }, { status: 499 });
  }
}

/** `GET /__e2e/relay-stats`: what the upstream saw since the last reset. */
export function relayStatsPayload(): Record<string, unknown> {
  const byModel = new Map<string, number>();
  for (const record of relayChatStats.requests) {
    byModel.set(record.model, (byModel.get(record.model) ?? 0) + 1);
  }
  return {
    total: relayChatStats.requests.length,
    by_model: Object.fromEntries(byModel),
    max_concurrent: relayChatStats.maxConcurrent,
    in_flight: relayChatStats.inFlight,
    rejected: relayChatStats.rejected,
    aborted: relayChatStats.aborted,
    completed: relayChatStats.completed,
    records: relayChatStats.requests.map((record) => ({
      model: record.model,
      aborted: record.aborted,
      completed: record.completed,
    })),
    bodies: relayChatStats.requests.map((record) => record.body),
  };
}

/** `POST /__e2e/relay-stats/reset`: a spec asserts on its own requests only. */
export function resetRelayStats(): void {
  relayChatStats.requests.length = 0;
  relayChatStats.rejected = 0;
  relayChatStats.inFlight = 0;
  relayChatStats.maxConcurrent = 0;
  relayChatStats.aborted = 0;
  relayChatStats.completed = 0;
}

/** The upstream handle boot publishes (and stops on shutdown). */
export interface RelayUpstream {
  readonly server: ServerType;
  readonly port: number;
}

export function createRelayUpstream(): Promise<RelayUpstream> {
  return startFixtureServer((incoming) => {
    const url = new URL(incoming.url);
    if (url.pathname === '/v1/models') {
      if (incoming.headers.get('authorization') === null) {
        return Response.json({ error: { message: 'missing key' } }, { status: 401 });
      }
      const presented = (incoming.headers.get('authorization') ?? '').replace(/^Bearer /, '');
      if (!E2E_ACCEPTED_RELAY_KEYS.includes(presented)) {
        return Response.json({ error: { message: 'invalid key' } }, { status: 401 });
      }
      return Response.json({
        object: 'list',
        data: E2E_RELAY_DISCOVERED_MODELS.map((id) => ({ id, name: id, object: 'model' })),
      });
    }
    // Health checks and the dictionary merge share this loopback upstream:
    // each caller's request is identified by the model id it asks for.
    if (url.pathname === '/v1/chat/completions' && incoming.method === 'POST') {
      if (incoming.headers.get('authorization') === null) {
        return Response.json({ error: { message: 'missing key' } }, { status: 401 });
      }
      return handleHealthCompletions(incoming);
    }
    return Response.json({ error: { message: 'not found' } }, { status: 404 });
  });
}
