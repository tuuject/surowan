/**
 * What the model is given to send with on Discord: the text limit the platform
 * really has, the tool schemas and wording of its host, and — beside them — the
 * Telegram and Playground surfaces pinned byte for byte, so none of this moves
 * a character of either.
 */
import { createHash } from 'node:crypto';
import { afterEach, expect, test } from 'vitest';
import { createSendTools, SendInputSchema, SendReplyInputSchema } from '../../src/capabilities/send/index.ts';
import { effectiveTextLimit } from '../../src/capabilities/send/support.ts';
import {
  DISCORD_MAX_TEXT_LENGTH,
  resolveConversationPolicy,
  TELEGRAM_MAX_TEXT_LENGTH,
} from '../../src/platform/im-host/policy.ts';
import { hostSends, invocations } from '../../src/store/schema/index.ts';
import { testTelegramHost } from '../helpers.ts';
import { closeConnectionFixtures, finish, openChain, sendCall } from './chain-fixtures.ts';
import { chainWithInvocation, deliveryTarget, toolAudit } from './send-fixtures.ts';

afterEach(closeConnectionFixtures);

test('Discord accepts 2000 characters, not 2001, and the rejection is audited before anything is sent', async () => {
  const chain = await openChain();
  const invocationId = await chainWithInvocation(chain);
  await chain.run(invocationId, [sendCall({ text: 'x'.repeat(2001) }), sendCall({ text: 'y'.repeat(2000) }), finish()]);
  // The first never reached the wire; the second did.
  expect(chain.rest.sent.map((request) => request.body.content.length)).toEqual([2000]);
  expect(toolAudit(chain)).toEqual([
    expect.objectContaining({ state: 'error', code: 'send_text_too_long' }),
    expect.objectContaining({ state: 'success', result: 'message_id=2' }),
  ]);
  // Nothing was claimed for the rejected one.
  expect(chain.store.orm.select().from(hostSends).all()).toHaveLength(1);
  await chain.closeChain();
});

test('a configured limit below Discord’s wins, and the model is told the limit that applies', async () => {
  const chain = await openChain({
    config: (config) => {
      config.agent.send_max_text_length = 1500;
    },
  });
  const invocationId = await chainWithInvocation(chain);
  await chain.run(invocationId, [sendCall({ text: 'x'.repeat(1501) }), sendCall({ text: 'ok' }), finish()]);
  expect(chain.rest.sent).toHaveLength(1);
  expect(toolAudit(chain)[0]).toMatchObject({ state: 'error', code: 'send_text_too_long' });
  const [registry] = chain.store.orm.select({ json: invocations.toolRegistryJson }).from(invocations).all();
  const send = (JSON.parse(registry?.json ?? '[]') as { name: string; description: string }[]).find(
    (tool) => tool.name === 'send',
  );
  expect(send?.description).toContain('Text MUST NOT exceed 1500 characters.');
  await chain.closeChain();
});

test('the text limit in force is the lower of the configured one and the platform’s, and Telegram is as it was', () => {
  const rate = { sendsPerWindow: 1, windowSeconds: 1 };
  const telegram = resolveConversationPolicy({ host: 'telegram', scope: 'group', sendRate: rate });
  const discord = resolveConversationPolicy({ host: 'discord', scope: 'group', sendRate: rate });
  expect(telegram.delivery.maxTextLength).toBe(TELEGRAM_MAX_TEXT_LENGTH);
  expect(discord.delivery.maxTextLength).toBe(DISCORD_MAX_TEXT_LENGTH);
  expect(effectiveTextLimit({ maxTextLength: undefined }, telegram.delivery)).toBe(4096);
  expect(effectiveTextLimit({ maxTextLength: 3000 }, telegram.delivery)).toBe(3000);
  expect(effectiveTextLimit({ maxTextLength: undefined }, discord.delivery)).toBe(2000);
  expect(effectiveTextLimit({ maxTextLength: 3000 }, discord.delivery)).toBe(2000);
  expect(effectiveTextLimit({ maxTextLength: 1500 }, discord.delivery)).toBe(1500);
});

test('the Discord send tools offer no markup mode and no stickers, and speak of Discord', async () => {
  const chain = await openChain();
  await chainWithInvocation(chain);
  const { ref } = deliveryTarget(chain);
  const tools = createSendTools({
    store: chain.store,
    host: chain.host,
    conversation: ref,
    maxTextLength: undefined,
    disallowBlankLines: false,
  } as never);
  for (const schema of [tools.send.parameters, tools.sendReply.parameters].map((value) => JSON.stringify(value))) {
    expect(schema).not.toContain('parse_mode');
    expect(schema).not.toContain('sticker');
    expect(schema).not.toContain('MarkdownV2');
    // The platform's limit is the pipeline's to enforce and audit, not the schema's.
    expect(schema).not.toContain('"maxLength":2000');
  }
  expect(JSON.stringify(tools.send.parameters)).toContain('"text","image","file"');
  for (const text of [tools.send.label, tools.send.description, tools.sendReply.label, tools.sendReply.description]) {
    expect(text).not.toMatch(/Telegram|sticker|parse_mode|MarkdownV2/);
    expect(text).toContain('Discord');
  }
  await chain.closeChain();
});

/**
 * The model-visible Telegram surface, as a digest of its labels, descriptions and
 * schemas under three configurations. A Playground room is worded and shaped the
 * same way. These digests were taken before the send tools learned about a second
 * host and must never change without a deliberate decision.
 */
const TELEGRAM_SURFACE_DIGESTS = {
  default: '9ed73613d7b9aef7e7082572c3d89ac87baa41611a8bfa7b4b757056cebab7b0',
  limited: '85ae0c9dd29fe3ccf1ed4bb356dde5c69ff9664ad69c721d3ca09d75e312b8da',
  guard: 'a401d8e62592ddb229c4ba1f208df2411cb1128f59b3c8317d77a17e23930b29',
} as const;

const SURFACE_VARIANTS: Record<keyof typeof TELEGRAM_SURFACE_DIGESTS, Record<string, unknown>> = {
  default: {},
  limited: { maxTextLength: 1000, disallowBlankLines: true, allowReplyMessageMultipleTimes: true },
  guard: { duplicateSendGuard: { onRejected() {} } },
};

for (const host of ['telegram', 'playground'] as const) {
  test(`the ${host} send surface is byte for byte what it always was`, () => {
    const policy = (scope: 'private' | 'group') =>
      resolveConversationPolicy({ host, scope, sendRate: { sendsPerWindow: 6, windowSeconds: 300 } });
    for (const [name, extra] of Object.entries(SURFACE_VARIANTS)) {
      const { send, sendReply } = createSendTools({
        host:
          host === 'telegram'
            ? testTelegramHost({} as never)
            : ({
                host: 'playground',
                policy: (conversation: { scope: 'private' | 'group' }) => policy(conversation.scope),
              } as never),
        conversation: { host, scope: 'private' },
        maxTextLength: undefined,
        disallowBlankLines: false,
        ...extra,
      } as never);
      const surface = {
        send: { label: send.label, description: send.description, parameters: send.parameters },
        sendReply: { label: sendReply.label, description: sendReply.description, parameters: sendReply.parameters },
      };
      expect(createHash('sha256').update(JSON.stringify(surface)).digest('hex')).toBe(
        TELEGRAM_SURFACE_DIGESTS[name as keyof typeof TELEGRAM_SURFACE_DIGESTS],
      );
      // The shared schemas themselves are the very objects they were.
      expect(send.parameters).toBe(SendInputSchema);
      expect(sendReply.parameters).toBe(SendReplyInputSchema);
    }
  });
}
