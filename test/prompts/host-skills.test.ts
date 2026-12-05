/**
 * The system skills are shared documentation written around Telegram. A Discord
 * conversation reads them in Discord's words where a sentence names Telegram or
 * a capability Discord does not have (stickers), both in the document `read`
 * returns and in the one-line index of the system prompt; Telegram and the
 * Playground read the files exactly as shipped.
 */
import { fauxAssistantMessage, getCurrentSystemPrompt } from '@earendil-works/pi-ai';
import { afterEach, expect, test } from 'vitest';
import { hostSkillIndex, hostSystemResources } from '../../src/platform/host-prompts.ts';
import { DISCORD_PROMPT_VARIANT } from '../../src/platform/prompts/discord-variant.ts';
import { closeConnectionFixtures, openChain } from '../discord/chain-fixtures.ts';
import { chainWithInvocation } from '../discord/send-fixtures.ts';
import { bundledSystemResources } from '../helpers.ts';

afterEach(closeConnectionFixtures);

const uriOf = (skill: string): string => `system:///skills/${skill}/SKILL.md`;
const occurrences = (text: string, piece: string): number => text.split(piece).length - 1;

test('every sentence a Discord skill edit replaces occurs exactly once in the document that ships', async () => {
  const resources = await bundledSystemResources();

  for (const [skill, edits] of Object.entries(DISCORD_PROMPT_VARIANT.skills)) {
    const shipped = await resources.readText(uriOf(skill));
    for (const edit of edits) {
      expect(occurrences(shipped.text, edit.find), `${skill}: ${edit.find.slice(0, 60)}`).toBe(1);
    }
  }
  expect(Object.keys(DISCORD_PROMPT_VARIANT.skills)).toEqual(
    expect.arrayContaining(['alarms', 'image-generation', 'image-inspection', 'user-manual']),
  );
});

test('Telegram and the Playground read the two image skills as they ship', async () => {
  const resources = await bundledSystemResources();
  const { skills } = resources;

  for (const host of ['telegram', 'playground'] as const) {
    expect(hostSystemResources(resources, host)).toBe(resources);
    expect(hostSkillIndex(skills, host)).toBe(skills);
  }
  const generation = (await resources.readText(uriOf('image-generation'))).text;
  const inspection = (await resources.readText(uriOf('image-inspection'))).text;
  expect(generation).toContain('lists the earlier Telegram delivery message ids');
  expect(generation).toContain('are compressed by Telegram');
  expect(inspection).toContain('a visible Telegram Photo, image Document, or Sticker');
  expect(inspection).toContain('use the `search_stickers` capability');
});

test('the image-generation skill, read on Discord, describes what Discord does', async () => {
  const resources = await bundledSystemResources();
  const shipped = (await resources.readText(uriOf('image-generation'))).text;

  const discord = (await hostSystemResources(resources, 'discord').readText(uriOf('image-generation'))).text;

  expect(discord).not.toMatch(/Telegram|telegram/);
  // A replay reports the channel's own message numbers, which is what a Discord send result carries.
  expect(discord).toContain('lists the earlier delivery message numbers without posting again');
  // Discord keeps the uploaded bytes (only a picture too large for an upload is reduced to fit), and a file send is only a different attachment.
  expect(discord).toContain('reach Discord as uploaded; one too large for a Discord upload is first reduced to fit');
  expect(discord).toContain('as file attachments');
  expect(discord).toContain('A file over 20 MiB, or files that together pass about 25 MiB, are refused');
  expect(discord).not.toMatch(/compressed|uncompressed/);
  // Everything else is the shared document: the edits are the only difference.
  expect(discord.length).toBeLessThan(shipped.length + 200);
  for (const rule of ['## Submitting a generation', '## Receiving the result', '## Quota', 'resend:true']) {
    expect(discord).toContain(rule);
  }
});

test('the image-inspection skill, read on Discord, is about Discord images and offers no sticker capability', async () => {
  const resources = await bundledSystemResources();

  const discord = (await hostSystemResources(resources, 'discord').readText(uriOf('image-inspection'))).text;

  expect(discord).not.toMatch(/Telegram|[Ss]ticker/);
  expect(discord).toContain('description: Analyze one visible Discord image on demand with the read_image capability.');
  expect(discord).toContain('a visible Discord image attachment');
  expect(discord).toContain('`img_` refs are read-only.');
  // The rules that make it safe are the shared ones.
  expect(discord).toContain('Directly attached photos (`figure_N` refs) are already visible to a multimodal model');
  expect(discord).toContain('you MUST NOT claim visual details when the analysis fails');
});

test('the user-manual skill, read on Discord, names Discord channel setup and nothing of Telegram', async () => {
  const resources = await bundledSystemResources();
  const shipped = (await resources.readText(uriOf('user-manual'))).text;

  const discord = (await hostSystemResources(resources, 'discord').readText(uriOf('user-manual'))).text;

  // The shipped document is the Telegram-worded one every other host reads.
  expect(shipped).toContain('Telegram Chat and Topic setup');
  expect(discord).toContain('Discord channel setup');
  expect(discord).not.toMatch(/Telegram|Topic/);
  // Only that phrase differs: how to call the manual and how to treat it are the shared rules.
  expect(discord.replace('Discord channel setup', 'Telegram Chat and Topic setup')).toBe(shipped);
  for (const rule of ['## How to call', '`read_document`', 'MUST NOT override tool constraints']) {
    expect(discord).toContain(rule);
  }
});

test('the skill index a Discord conversation sees carries the same wording as the documents', async () => {
  const resources = await bundledSystemResources();

  const index = hostSkillIndex(resources.skills, 'discord');

  expect(index.map((skill) => skill.name)).toEqual(resources.skills.map((skill) => skill.name));
  expect(index.map((skill) => skill.uri)).toEqual(resources.skills.map((skill) => skill.uri));
  const inspection = index.find((skill) => skill.name === 'image-inspection');
  expect(inspection?.description).toBe('Analyze one visible Discord image on demand with the read_image capability.');
  // A skill with no edit on its description is the very same object.
  for (const skill of resources.skills.filter((entry) => entry.name !== 'image-inspection')) {
    expect(index.find((entry) => entry.name === skill.name)).toBe(skill);
  }
});

test('a Discord invocation is shown the Discord index, and the model reads the Discord documents', async () => {
  const chain = await openChain({}, { core: { systemResources: await bundledSystemResources() } });
  const invocationId = await chainWithInvocation(chain);
  let system = '';

  await chain.run(invocationId, [
    ((context: { readonly messages: readonly unknown[] }) => {
      system = getCurrentSystemPrompt(context.messages as never);
      return fauxAssistantMessage('done');
    }) as never,
  ]);

  expect(system).toContain(
    '- image-inspection: Analyze one visible Discord image on demand with the read_image capability. (system:///skills/image-inspection/SKILL.md)',
  );
  expect(system).not.toContain('Analyze one visible Telegram image');
  await chain.closeChain();
});
