/**
 * `read_member_profile` on Discord: the member token the message headers show
 * (`uid:<Snowflake>`), the authorization (the member must have appeared in this
 * very channel's history), the guild member endpoint, and an avatar that comes
 * from Discord's CDN under a 10 MB cap.
 *
 * The tool, the host's profile reader, the store and the runtime are real; only
 * the REST wire and the CDN are fakes.
 */
import { fauxAssistantMessage, fauxToolCall } from '@earendil-works/pi-ai';
import { eq } from 'drizzle-orm';
import sharp from 'sharp';
import { afterEach, expect, test } from 'vitest';
import type { DiscordGuildMember } from '../../src/adapters/local-monolith/discord/transport.ts';
import { invocations, messageRevisions, senders, toolCalls } from '../../src/store/schema/index.ts';
import {
  ALICE_ID,
  BOB_ID,
  closeConnectionFixtures,
  discordMessage,
  finish,
  GUILD_ID,
  MESSAGE_ID,
  OTHER_CHANNEL_ID,
  openChain,
} from './chain-fixtures.ts';
import { chainWithInvocation, deliveryTarget } from './send-fixtures.ts';

afterEach(closeConnectionFixtures);

const GUILD_AVATAR = 'a1b2c3d4e5f60718293a4b5c6d7e8f90';
const USER_AVATAR = '0f9e8d7c6b5a49382716f5e4d3c2b1a0';
const JOINED_AT = '2024-05-01T08:00:00.000000+00:00';

const member = (overrides: Partial<DiscordGuildMember> = {}): DiscordGuildMember => ({
  user: { id: ALICE_ID, username: 'alice', globalName: 'Alice', bot: false, avatar: USER_AVATAR },
  nick: 'Ali',
  avatar: GUILD_AVATAR,
  joinedAt: JOINED_AT,
  ...overrides,
});

const guildAvatarUrl = `https://cdn.discordapp.com/guilds/${GUILD_ID}/users/${ALICE_ID}/avatars/${GUILD_AVATAR}.png?size=512`;
const userAvatarUrl = `https://cdn.discordapp.com/avatars/${ALICE_ID}/${USER_AVATAR}.png?size=512`;

const profileCall = (token: string) =>
  fauxAssistantMessage(fauxToolCall('read_member_profile', { member: token }), { stopReason: 'toolUse' });

async function avatarBytes(): Promise<Uint8Array> {
  return new Uint8Array(
    await sharp({ create: { width: 16, height: 16, channels: 3, background: { r: 9, g: 8, b: 7 } } })
      .png()
      .toBuffer(),
  );
}

/** Alice has spoken in the channel; her message is waiting in an invocation. */
async function chainWithAlice(options: Parameters<typeof openChain>[0] = {}) {
  const chain = await openChain(options);
  const invocationId = await chainWithInvocation(chain);
  return { chain, invocationId };
}

const profileCalls = (chain: Awaited<ReturnType<typeof openChain>>) =>
  chain.store.orm
    .select({ state: toolCalls.state, result: toolCalls.resultText, code: toolCalls.errorCode })
    .from(toolCalls)
    .all();

test('a member who has spoken in the channel is read from the guild, avatar included', async () => {
  const { chain, invocationId } = await chainWithAlice();
  chain.rest.members.set(`${GUILD_ID}:${ALICE_ID}`, member());
  chain.cdn.serve(guildAvatarUrl, await avatarBytes(), 'image/png');

  await chain.run(invocationId, [profileCall(`uid:${ALICE_ID}`), finish()]);

  // The guild is the one the channel's state row recorded; the user is the one the token names.
  expect(chain.rest.memberLookups).toEqual([{ guildId: GUILD_ID, userId: ALICE_ID }]);
  const [call] = profileCalls(chain);
  expect(call?.state).toBe('success');
  expect(JSON.parse(call?.result ?? '{}')).toEqual({
    display_name: 'Ali',
    username: 'alice',
    is_bot: false,
    standing: null,
    title: null,
    bio: null,
    language_code: null,
    joined_at: JOINED_AT,
    avatar: 'included below as an image',
  });
  // The picture came from the CDN, under the guild's own avatar address, and nothing redirected it.
  expect(chain.cdn.requests.map((request) => [request.url, request.redirect])).toEqual([[guildAvatarUrl, 'error']]);
  // The model was offered the tool with Discord's own member format and what Discord can report.
  const [registry] = chain.store.orm.select({ json: invocations.toolRegistryJson }).from(invocations).all();
  const tool = (JSON.parse(registry?.json ?? '[]') as { name: string; label?: string; description: string }[]).find(
    (entry) => entry.name === 'read_member_profile',
  );
  expect(tool?.description).toContain('`uid:<n>`');
  expect(tool?.description).toContain('Discord reports the server nickname');
  expect(tool?.description).not.toContain('Telegram');
  await chain.closeChain();
});

test('a member without a server avatar shows the account avatar, and one without any attaches nothing', async () => {
  const { chain, invocationId } = await chainWithAlice();
  chain.rest.members.set(`${GUILD_ID}:${ALICE_ID}`, member({ avatar: null }));
  chain.cdn.serve(userAvatarUrl, await avatarBytes(), 'image/png');
  await chain.run(invocationId, [profileCall(`uid:${ALICE_ID}`), finish()]);
  expect(chain.cdn.requests.map((request) => request.url)).toEqual([userAvatarUrl]);
  expect(JSON.parse(profileCalls(chain)[0]?.result ?? '{}')).toMatchObject({ avatar: 'included below as an image' });

  chain.cdn.requests.length = 0;
  chain.rest.members.set(
    `${GUILD_ID}:${ALICE_ID}`,
    member({ avatar: null, user: { id: ALICE_ID, username: 'alice', globalName: null, bot: false, avatar: null } }),
  );
  const reader = chain.host.profiles?.();
  const profile = await reader?.read({
    conversation: deliveryTarget(chain).ref,
    ref: `uid:${ALICE_ID}`,
    signal: new AbortController().signal,
  });
  expect(profile).toMatchObject({ avatar: null, displayName: 'Ali' });
  expect(chain.cdn.requests).toEqual([]);
  await chain.closeChain();
});

test('a member who never spoke in this channel is refused before Discord is asked anything', async () => {
  const { chain, invocationId } = await chainWithAlice({
    config: (config) => {
      config.discord.chats = [...config.discord.chats, { id: OTHER_CHANNEL_ID }];
    },
  });
  // Bob is a member of the guild, and he has spoken — in another channel's Chat.
  chain.rest.members.set(
    `${GUILD_ID}:${BOB_ID}`,
    member({ user: { id: BOB_ID, username: 'bob', globalName: 'Bob', bot: false, avatar: null } }),
  );
  await chain.create(
    discordMessage({
      id: MESSAGE_ID(5),
      channelId: OTHER_CHANNEL_ID,
      content: 'elsewhere',
      author: { id: BOB_ID, username: 'bob' },
    }),
  );

  await chain.run(invocationId, [profileCall(`uid:${BOB_ID}`), profileCall('uid:1100000000000000999'), finish()]);

  const calls = profileCalls(chain);
  expect(calls.map((call) => call.state)).toEqual(['success', 'success']);
  expect(calls[0]?.result).toContain('is part of this conversation');
  expect(calls[0]?.result).toContain(`No member "uid:${BOB_ID}"`);
  expect(chain.rest.memberLookups).toEqual([]);
  expect(chain.cdn.requests).toEqual([]);
  await chain.closeChain();
});

test('a token that is not a Discord member token names nobody', async () => {
  const { chain } = await chainWithAlice();
  chain.rest.members.set(`${GUILD_ID}:${ALICE_ID}`, member());
  const reader = chain.host.profiles?.();
  const { ref } = deliveryTarget(chain);

  for (const token of [
    `uid:0`,
    `uid:0${ALICE_ID}`,
    `uid:${ALICE_ID}x`,
    'uid:99999999999999999999',
    'uid:9223372036854775808',
    'uid:-5',
    'member:member_1',
    ALICE_ID,
    '@alice',
    '',
  ]) {
    expect(await reader?.read({ conversation: ref, ref: token, signal: new AbortController().signal })).toBeNull();
  }
  // Another host's conversation reference is never read through this host.
  expect(
    await reader?.read({
      conversation: { ...ref, host: 'telegram' },
      ref: `uid:${ALICE_ID}`,
      signal: new AbortController().signal,
    }),
  ).toBeNull();
  expect(chain.rest.memberLookups).toEqual([]);
  await chain.closeChain();
});

test('a member who has left the guild is still described by what the channel stored', async () => {
  const { chain, invocationId } = await chainWithAlice();
  // Discord has no such member any more: the lookup is a 404.

  await chain.run(invocationId, [profileCall(`uid:${ALICE_ID}`), finish()]);

  expect(chain.rest.memberLookups).toHaveLength(1);
  expect(JSON.parse(profileCalls(chain)[0]?.result ?? '{}')).toEqual({
    display_name: 'Alice',
    username: 'alice',
    is_bot: false,
    standing: null,
    title: null,
    bio: null,
    language_code: null,
    joined_at: null,
    avatar: 'none',
  });
  await chain.closeChain();
});

/** What another guild's message does to the one sender row Discord's accounts share across guilds. */
function nickedElsewhere(chain: Awaited<ReturnType<typeof openChain>>, nick: string): void {
  chain.store.orm
    .update(senders)
    .set({ displayName: nick })
    .where(eq(senders.hostSenderId, BigInt(ALICE_ID)))
    .run();
}

test('the fallback names the account, never a nickname another guild gave the shared sender row', async () => {
  const { chain, invocationId } = await chainWithAlice();
  nickedElsewhere(chain, 'Ali from the other server');
  // Discord has no such member any more: the lookup is a 404 and the stored row is all there is.

  await chain.run(invocationId, [profileCall(`uid:${ALICE_ID}`), finish()]);

  expect(JSON.parse(profileCalls(chain)[0]?.result ?? '{}')).toMatchObject({
    display_name: 'Alice',
    username: 'alice',
  });
  expect(profileCalls(chain)[0]?.result).not.toContain('other server');
  await chain.closeChain();
});

test('the fallback uses the username when the account has no display name, and for a row stored before names were kept', async () => {
  const chain = await openChain();
  const received = new Date();
  await chain.create(
    discordMessage({ id: MESSAGE_ID(1), content: 'hi', timestamp: received, author: { globalName: null } }),
  );
  const [invocationId] = chain.due(received);
  if (invocationId === undefined) {
    throw new Error('expected an invocation');
  }
  nickedElsewhere(chain, 'Ali from the other server');

  await chain.run(invocationId, [profileCall(`uid:${ALICE_ID}`), finish()]);
  // The same, for a fragment written before the account's name was kept in it.
  for (const row of chain.store.orm.select().from(messageRevisions).all()) {
    const fragment = JSON.parse(row.rawFragmentJson ?? '{}') as { author: Record<string, unknown> };
    delete fragment.author.global_name;
    chain.store.orm
      .update(messageRevisions)
      .set({ rawFragmentJson: JSON.stringify(fragment) })
      .where(eq(messageRevisions.id, row.id))
      .run();
  }
  const reader = chain.host.profiles?.();
  const profile = await reader?.read({
    conversation: deliveryTarget(chain).ref,
    ref: `uid:${ALICE_ID}`,
    signal: new AbortController().signal,
  });

  expect(JSON.parse(profileCalls(chain)[0]?.result ?? '{}')).toMatchObject({ display_name: 'alice' });
  expect(profile).toMatchObject({ displayName: 'alice', username: 'alice' });
  await chain.closeChain();
});

test('an avatar that outgrows 10 MB is dropped, and the profile is still returned', async () => {
  const { chain, invocationId } = await chainWithAlice();
  chain.rest.members.set(`${GUILD_ID}:${ALICE_ID}`, member());
  chain.cdn.serveStream(guildAvatarUrl, 11, 1024 * 1024);

  await chain.run(invocationId, [profileCall(`uid:${ALICE_ID}`), finish()]);

  expect(JSON.parse(profileCalls(chain)[0]?.result ?? '{}')).toMatchObject({ display_name: 'Ali', avatar: 'none' });
  await chain.closeChain();
});

test('a profile read with no live connection says the host is not connected', async () => {
  const { chain, invocationId } = await chainWithAlice();
  chain.holder.set(undefined);

  await chain.run(invocationId, [profileCall(`uid:${ALICE_ID}`), finish()]);

  expect(profileCalls(chain)).toEqual([expect.objectContaining({ state: 'error', code: 'profile_unavailable' })]);
  await chain.closeChain();
});
