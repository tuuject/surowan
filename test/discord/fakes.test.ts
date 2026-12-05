/**
 * The Discord fakes the other tests stand on. A fake that is looser than the
 * wire it stands for lets a downloader or a host pass a test it would fail in
 * production, so what they promise is pinned here: the CDN fake behaves like a
 * real `fetch` about the options a request carries (including those inherited
 * from a `Request`), redirects and cancellation; the REST fake refuses a call
 * that was cancelled before it started, answers for every message it accepted,
 * and addresses attachments by what the downloader will really request.
 */
import { fauxAssistantMessage, fauxToolCall } from '@earendil-works/pi-ai';
import { eq } from 'drizzle-orm';
import { afterEach, expect, test } from 'vitest';
import { DISCORD_CDN_HOSTS, parseDiscordCdnUrl } from '../../src/adapters/local-monolith/discord/media.ts';
import { toolCalls } from '../../src/store/schema/index.ts';
import { CHANNEL_ID, closeConnectionFixtures, finish, openChain } from './chain-fixtures.ts';
import { FakeCdn } from './media-fakes.ts';
import { FakeDiscordRest } from './rest-fakes.ts';
import { chainWithInvocation } from './send-fixtures.ts';

afterEach(closeConnectionFixtures);

const A = 'https://cdn.discordapp.com/a.png';
const B = 'https://cdn.discordapp.com/b.png';
const C = 'https://cdn.discordapp.com/c.png';

test('a request inherits what its Request carries, and init overrides it', async () => {
  const cdn = new FakeCdn();
  cdn.serve(A, new Uint8Array([1]));
  cdn.redirect(B, A);

  // The redirect mode and the headers of a Request are the request's own.
  await expect(
    cdn.fetch(new Request(B, { redirect: 'error', headers: { 'x-from': 'request', 'x-keep': '1' } })),
  ).rejects.toThrow(/fetch failed/);
  // init wins over the Request it is given with.
  const followed = await cdn.fetch(new Request(B, { redirect: 'error' }), {
    redirect: 'follow',
    headers: { 'x-from': 'init' },
  });

  expect(followed.status).toBe(200);
  expect(cdn.requests.map((request) => [request.url, request.redirect])).toEqual([
    [B, 'error'],
    [B, 'follow'],
    [A, 'follow'],
  ]);
  expect(cdn.requests[0]?.headers).toMatchObject({ 'x-from': 'request', 'x-keep': '1' });
  // Headers given with `init` replace those of the Request rather than merging with them.
  expect(cdn.requests[1]?.headers).toEqual({ 'x-from': 'init' });
});

test('a manual redirect is handed back as the 3xx it is, and a followed one is bounded', async () => {
  const cdn = new FakeCdn();
  cdn.redirect(A, B);
  cdn.redirect(B, A);
  cdn.redirect(C, C);

  const manual = await cdn.fetch(A, { redirect: 'manual' });
  expect([manual.status, manual.headers.get('location')]).toEqual([302, B]);
  expect(cdn.requests).toHaveLength(1);

  // Two addresses redirecting to each other, and one to itself, never end: like a real client, give up.
  await expect(cdn.fetch(A)).rejects.toThrow(/fetch failed/);
  await expect(cdn.fetch(C, { redirect: 'follow' })).rejects.toThrow(/fetch failed/);
  expect(cdn.requests.length).toBeLessThan(100);
});

test('a request cancelled before it starts, or while its body streams, is cancelled', async () => {
  const cdn = new FakeCdn();
  cdn.serve(A, new Uint8Array([1]));
  cdn.serveStream(B, 50, 1024);

  const before = AbortSignal.abort(new Error('stopped'));
  await expect(cdn.fetch(A, { signal: before })).rejects.toThrow('stopped');
  // A call that never started is not on the record of what was requested.
  expect(cdn.requests).toEqual([]);

  const controller = new AbortController();
  const response = await cdn.fetch(B, { signal: controller.signal });
  const reader = (response.body as ReadableStream<Uint8Array>).getReader();
  expect((await reader.read()).done).toBe(false);
  controller.abort(new Error('cancelled mid-body'));
  await expect(reader.read()).rejects.toThrow('cancelled mid-body');
});

test('the CDN hosts the fake serves are the ones the downloader accepts', () => {
  expect(DISCORD_CDN_HOSTS.has('cdn.discordapp.com')).toBe(true);
  expect(parseDiscordCdnUrl(A)?.href).toBe(A);
});

const files = [
  { name: 'one.png', data: new Uint8Array([1]), contentType: 'image/png' },
  { name: 'two files.png', data: new Uint8Array([2]), contentType: 'image/png' },
];
const body = { content: '', allowed_mentions: { parse: [] } } as const;
const never = new AbortController().signal;

test('every message the fake accepted can be read back, a text message with no attachments', async () => {
  const rest = new FakeDiscordRest();

  const text = await rest.createMessage(CHANNEL_ID, { ...body, content: 'hello' }, undefined);
  const withFiles = await rest.createMessage(CHANNEL_ID, body, undefined, files);

  expect(await rest.getMessage(CHANNEL_ID, text.id, never)).toEqual({ id: text.id, attachments: [] });
  expect((await rest.getMessage(CHANNEL_ID, withFiles.id, never))?.attachments).toHaveLength(2);
  // A message nobody sent is Discord's 404, which the transport reports as `null`.
  expect(await rest.getMessage(CHANNEL_ID, '1', never)).toBeNull();
});

test('attachments are addressed as the downloader will request them, each with its own override', async () => {
  const rest = new FakeDiscordRest();
  const created = await rest.createMessage(CHANNEL_ID, body, undefined, files);
  const [first, second] = created.attachments ?? [];
  if (first === null || second === null || first === undefined || second === undefined) {
    throw new Error('expected two attachments');
  }
  rest.overrideAttachmentUrl(first.id, 'https://evil.example/one.png');

  const read = await rest.getMessage(CHANNEL_ID, created.id, never);

  const [one, two] = read?.attachments ?? [];
  expect(one?.url).toBe('https://evil.example/one.png');
  // The other attachment is untouched by the override, and its name is a path segment: the space is %20.
  expect(two?.url).toMatch(new RegExp(`/attachments/${CHANNEL_ID}/${second.id}/two%20files\\.png\\?`));
  expect(parseDiscordCdnUrl(two?.url ?? '')?.href).toBe(two?.url);
  // Its bytes are served at exactly that address.
  const served = await rest.cdn.fetch(two?.url ?? '');
  expect(new Uint8Array(await served.arrayBuffer())).toEqual(new Uint8Array([2]));
});

test('a call cancelled before it started is refused and leaves no trace', async () => {
  const rest = new FakeDiscordRest();
  const created = await rest.createMessage(CHANNEL_ID, body, undefined, files);
  const cancelled = AbortSignal.abort(new Error('stopped'));

  await expect(rest.getMessage(CHANNEL_ID, created.id, cancelled)).rejects.toThrow('stopped');
  await expect(rest.getGuildMember('1', '2', cancelled)).rejects.toThrow('stopped');

  expect(rest.fetched).toEqual([]);
  expect(rest.memberLookups).toEqual([]);
});

test('the chain accepts only options it can honour, and a system resource override is the one the model reads', async () => {
  const resources = {
    skills: [],
    resolve: (uri: string) => uri,
    readText: (uri: string) => Promise.resolve({ uri, text: 'MY OWN SKILL TEXT', truncated: false }),
  };
  const chain = await openChain({}, { core: { systemResources: resources as never } });
  const invocationId = await chainWithInvocation(chain);

  await chain.run(invocationId, [
    fauxAssistantMessage(fauxToolCall('read', { uri: 'system:///skills/mine/SKILL.md' }), { stopReason: 'toolUse' }),
    finish(),
  ]);

  // The override reached the runtime instead of being overwritten by the fixture's own.
  expect(
    chain.store.orm
      .select({ result: toolCalls.resultText })
      .from(toolCalls)
      .where(eq(toolCalls.toolName, 'read'))
      .all(),
  ).toEqual([{ result: 'MY OWN SKILL TEXT' }]);
  // The pieces the chain builds both halves from cannot be replaced from outside.
  // @ts-expect-error `store` is the chain's own: a second one would leave ingestion and runtime on different data.
  const unsupported: Parameters<typeof openChain>[1] = { core: { store: undefined } };
  expect(unsupported).toBeDefined();
  await chain.closeChain();
});
