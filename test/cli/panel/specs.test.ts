import { describe, expect, it } from 'vitest';
import { OPTIONS } from '../../../packages/cli/src/args/spec.ts';
import { PANEL_SPECS } from '../../../packages/cli/src/panel/specs/index.ts';
import { loginPanel, panelFixture, runCli } from './fixtures.ts';

describe('surowan-utils panel spec table', () => {
  it('declares every query flag a route forwards as a CLI option', () => {
    // A param missing from OPTIONS is rejected by the argument parser before
    // the spec ever sees it, so the route silently loses that filter.
    const missing = PANEL_SPECS.flatMap((spec) =>
      (spec.params ?? [])
        .map((entry) => entry.split('=')[0] ?? '')
        .filter((flag) => !Object.hasOwn(OPTIONS, flag))
        .map((flag) => `${spec.command} --${flag}`),
    );
    expect(missing).toEqual([]);
  });

  it('forwards --days to the usage series', async () => {
    const fixture = await panelFixture();
    try {
      await loginPanel(fixture);
      const usage = await runCli(['usage', '--days', '30', '--json'], fixture);
      expect(usage.code, usage.stderr).toBe(0);
      const series = JSON.parse(usage.stdout) as { days: number; series: readonly unknown[] };
      expect(series.days).toBe(30);
      expect(series.series).toHaveLength(30);
    } finally {
      await fixture.close();
    }
  }, 60_000);

  it('forwards the image generation filters under their query names', async () => {
    const fixture = await panelFixture();
    try {
      await loginPanel(fixture);
      const flags = ['--view', 'summary', '--status', 'failed', '--source', 'agent', '--model-id', 'm', '--q', 'cat'];
      const range = ['--input-asset-id', 'a', '--from', '2026-12-01T00:00Z', '--to', '2026-12-02T00:00Z'];
      const dry = await runCli(['image', 'generation', 'list', ...flags, ...range, '--dry-run', '--json'], fixture);
      expect(dry.code, dry.stderr).toBe(0);
      const url = new URL((JSON.parse(dry.stdout) as { path: string }).path, 'http://admin.test');
      expect(Object.fromEntries(url.searchParams)).toEqual({
        view: 'summary',
        status: 'failed',
        source: 'agent',
        model_id: 'm',
        q: 'cat',
        input_asset_id: 'a',
        from: '2026-12-01T00:00Z',
        to: '2026-12-02T00:00Z',
      });
    } finally {
      await fixture.close();
    }
  }, 60_000);

  it('forwards the image asset source filter', async () => {
    const fixture = await panelFixture();
    try {
      await loginPanel(fixture);
      const dry = await runCli(['image', 'asset', 'list', '--source', 'upload,chat', '--dry-run', '--json'], fixture);
      expect(dry.code, dry.stderr).toBe(0);
      const url = new URL((JSON.parse(dry.stdout) as { path: string }).path, 'http://admin.test');
      expect(Object.fromEntries(url.searchParams)).toEqual({ source: 'upload,chat' });
    } finally {
      await fixture.close();
    }
  }, 60_000);

  it('forwards --range, --timezone and --role to the cost routes', async () => {
    const fixture = await panelFixture();
    try {
      await loginPanel(fixture);
      const summary = await runCli(
        ['cost', 'summary', '--range', '24h', '--timezone', 'Asia/Kolkata', '--json'],
        fixture,
      );
      expect(summary.code, summary.stderr).toBe(0);
      const parsed = JSON.parse(summary.stdout) as { range: string; timezone: string; series: readonly unknown[] };
      expect(parsed).toMatchObject({ range: '24h', timezone: 'Asia/Kolkata' });
      expect(parsed.series).toHaveLength(24);
      const list = await runCli(['cost', 'list', '--role', 'decision', '--json'], fixture);
      expect(list.code, list.stderr).toBe(0);
      expect(JSON.parse(list.stdout)).toMatchObject({ items: [], total: 0, total_cost: 0 });
    } finally {
      await fixture.close();
    }
  }, 60_000);
});
