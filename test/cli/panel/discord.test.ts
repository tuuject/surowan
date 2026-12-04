import { describe, expect, it } from 'vitest';
import { errorCode, loginPanel, panelFixture, runCli } from './fixtures.ts';

/** A Snowflake above 2^53: any number conversion on the way would change its last digits. */
const CHANNEL = '1122334455667788990';

describe('surowan-utils Discord commands', () => {
  it('shows the Discord connection page through the same route the panel uses', async () => {
    const fixture = await panelFixture();
    try {
      await loginPanel(fixture);
      const shown = await runCli(['discord', 'show', '--json'], fixture);
      expect(shown.code, shown.stderr).toBe(0);
      expect(JSON.parse(shown.stdout)).toMatchObject({
        status: { status: 'disabled' },
        discord_section_present: false,
        token_configured: false,
        bucket_timing: { saved: { bucket_window_seconds: 15 } },
      });
    } finally {
      await fixture.close();
    }
  }, 60_000);

  it('sends host as a query flag and keeps a Snowflake in the path exactly', async () => {
    const fixture = await panelFixture();
    try {
      await loginPanel(fixture);
      const planned = await runCli(
        ['chat', 'participation', CHANNEL, '--host', 'discord', '--set-json', 'at_only=true', '--dry-run', '--json'],
        fixture,
      );
      expect(planned.code, planned.stderr).toBe(0);
      expect(JSON.parse(planned.stdout)).toMatchObject({
        method: 'PUT',
        path: `/api/chats/${CHANNEL}/participation?host=discord`,
        body: { at_only: true },
      });

      for (const args of [
        ['chat', 'list', '--host', 'discord'],
        ['message', 'list', '--host', 'discord', '--chat', CHANNEL],
        ['context', 'list', '--host', 'discord'],
        ['memo', 'chats', '--host', 'discord'],
        ['group-memory', 'list', '--host', 'discord', '--chat', CHANNEL],
        ['alarm', 'list', '--host', 'discord'],
        ['dictionary', 'settings', 'show', '--host', 'discord', '--chat', CHANNEL],
      ]) {
        const dry = await runCli([...args, '--dry-run', '--json'], fixture);
        expect(dry.code, `${args.join(' ')}: ${dry.stderr}`).toBe(0);
        expect(JSON.parse(dry.stdout).path as string, args.join(' ')).toContain('host=discord');
      }
      const unknown = await runCli(['chat', 'list', '--hostile', 'x', '--json'], fixture);
      expect(errorCode(unknown)).toBe('invalid_arguments');
    } finally {
      await fixture.close();
    }
  }, 60_000);

  it('asks for confirmation before clearing the Discord token, like Telegram', async () => {
    const fixture = await panelFixture();
    try {
      await loginPanel(fixture);
      const refused = await runCli(['discord', 'token', 'clear', '--json'], fixture);
      expect(refused.code).toBe(2);
      expect(errorCode(refused)).toBe('confirmation_required');
      // The generic token row refuses a null: only the confirmed clear row may send it.
      const generic = await runCli(['discord', 'token', '--set-json', 'token=null', '--json'], fixture);
      expect(generic.code).toBe(2);
    } finally {
      await fixture.close();
    }
  }, 60_000);
});
