/**
 * Every `surowan-client` command the Admin Panel's review prompt tells an agent
 * to run, executed against a real server.
 *
 * The prompt is generated text: a route rename or a flag change would leave the
 * operator's exported review pointing at something that no longer works. The
 * commands are read out of the generated sections, so this fails here instead.
 *
 * A `<Telegram chat id>` placeholder is filled with the fixture's configured
 * chat, and an invocation id the fixture does not have is expected to answer
 * `not_found` — which still proves the route resolved.
 *
 * No command in the prompt may carry `--yes`: an agent that copies the line
 * verbatim would turn the confirmation gate into a formality. The replay line is
 * therefore run with `--yes` supplied here, and the rule itself is asserted.
 */
import { beforeAll, describe, expect, test } from 'vitest';
import { reviewPromptSections } from '../../apps/admin-next/src/lib/review-prompt.ts';
import {
  CLIENT_E2E_REQUIRED,
  type ClientHarness,
  clientHarness,
  goAvailable,
  installClientHooks,
  loginWithKey,
} from './surowan-client-harness.ts';

installClientHooks();

const go = goAvailable();
/** The fixture's configured Telegram chat, which `testConfigJsonc` provides. */
const CHAT_ID = '123456789';
/**
 * Guidance for the operator rather than a command for the agent: `login` needs
 * the operator's key and endpoint, and the manual's suite runs it properly.
 */
const GUIDANCE = /^surowan-client login$/u;
const SUBSTITUTIONS: Readonly<Record<string, string>> = {
  '<Telegram chat id>': CHAT_ID,
  '<id>': '4001',
  '<keyword>': 'invocation',
};

/** The `surowan-client` invocations inside the generated sections, in order. */
export function reviewCommands(sections: readonly string[]): readonly string[] {
  const commands: string[] = [];
  for (const section of sections) {
    for (const match of section.matchAll(/`surowan-client [^`]+`/gu)) {
      let command = (match[0] as string).slice(1, -1);
      if (GUIDANCE.test(command)) {
        continue;
      }
      for (const [placeholder, value] of Object.entries(SUBSTITUTIONS)) {
        command = command.split(placeholder).join(value);
      }
      commands.push(command);
    }
  }
  return commands;
}

describe.skipIf(!go && !CLIENT_E2E_REQUIRED)('the review prompt client commands', { timeout: 300_000 }, () => {
  let harness: ClientHarness | undefined;
  let home: string | undefined;

  beforeAll(async () => {
    harness = await clientHarness();
    home = await harness.home();
    await loginWithKey(harness, home, harness.allKey);
  }, 300_000);

  test('no command in the prompt carries --yes', () => {
    for (const purpose of ['tune', 'develop'] as const) {
      for (const section of reviewPromptSections(purpose, ['telegram', 'discord'])) {
        for (const match of section.matchAll(/`surowan-client [^`]+`/gu)) {
          expect(match[0], `${purpose}: ${match[0]}`).not.toContain('--yes');
        }
      }
    }
  });

  test.each(
    (['tune', 'develop'] as const).flatMap((purpose) =>
      reviewCommands(reviewPromptSections(purpose, ['telegram', 'discord'])).map((command, index) => [
        `${purpose}-${index}`,
        command,
      ]),
    ),
  )('command %s runs', async (_label, command) => {
    if (harness === undefined || home === undefined) {
      throw new Error('the fixture did not start');
    }
    await loginWithKey(harness, home, harness.allKey);
    const args = command
      .slice('surowan-client '.length)
      .trim()
      .split(/\s+/u)
      .map((argument) => argument.replace(/^'|'$/gu, ''));
    // The prompt never prints `--yes`; the paid replay only runs once the
    // operator has agreed, which this test stands in for.
    if (args.includes('/api/invocations/4001/replay')) {
      args.push('--yes');
    }
    const result = await harness.run(home, args);
    const notInFixture = result.stderr.includes('"error":"not_found"');
    expect(result.code === 0 || notInFixture, `${command}\n${result.stdout}\n${result.stderr}`).toBe(true);
  });
});
