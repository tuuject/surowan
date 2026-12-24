import { expect, test } from 'vitest';
import { TOOL_CATALOG } from '../../src/ingress/admin/mcp/tools.ts';

test('documented query parameters reach the tool schema and name only parameters the route forwards', () => {
  const stray = TOOL_CATALOG.entries.flatMap(({ spec, tool }) =>
    Object.entries(spec.paramDocs ?? {})
      .filter(([key, text]) => {
        const property = tool.inputSchema.properties?.[key] as { description?: string } | undefined;
        return property?.description !== text;
      })
      .map(([key]) => `${spec.command} ${key}`),
  );
  expect(stray).toEqual([]);
  // Issue #212: an agent cannot search this list without knowing what each filter matches.
  const list = TOOL_CATALOG.tools.find((tool) => tool.name === 'surowan_image_generation_list');
  const undocumented = Object.entries(list?.inputSchema.properties ?? {})
    .filter(([key, property]) => (property as { description?: string }).description === `Query parameter ${key}`)
    .map(([key]) => key);
  expect(undocumented).toEqual([]);
});

test('the token clear tools say what the clear does to the keychain: it keeps the entry', () => {
  // `PUT /discord` and `PUT /telegram` with a null token leave the entry for the Keychain page
  // (see the clear cases in `discord.test.ts` and `telegram.test.ts`); a tool must not promise otherwise.
  for (const name of ['surowan_telegram_token_clear', 'surowan_discord_token_clear']) {
    const description = TOOL_CATALOG.tools.find((tool) => tool.name === name)?.description ?? '';
    expect({ name, recycles: /recycl|reclaim/i.test(description) }).toEqual({ name, recycles: false });
    expect({ name, keeps: /keychain entry is kept/i.test(description) }).toEqual({ name, keeps: true });
  }
});
