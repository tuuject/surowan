import { readdirSync } from 'node:fs';
import { join } from 'node:path';
import { expect, type Page, type Request } from '@playwright/test';
import { adminUrl, test, watchPageIssues } from './helpers.ts';

/**
 * One smoke test per panel route: the built bundle renders that route under the
 * production CSP with a signed-in session, and it stays read-only and
 * same-origin while doing so.
 *
 * Nothing here reads visible copy, an accessible name or a locale. A route
 * "rendered" means its `<main>` has content, the router fell through to no error
 * boundary, every `/api/` answer was a success and the page produced no console
 * error, no uncaught error, no write call and no cross-origin request.
 *
 * A last test keeps the table complete by walking `src/routes/`, so a new page
 * cannot ship without its smoke test.
 */
// `passkeys` sets `admin.public_url`, which is also what opens `/oauth/authorize`.
test.use({ signedIn: true, passkeys: true });

interface RouteCase {
  readonly path: string;
  /** What has to have content; a page outside the panel shell has no `<main>`. */
  readonly landmark?: string;
  /** Answers the route's read probes in-process, before it navigates. */
  readonly stub?: (page: Page) => Promise<void>;
}

/**
 * Answers one read the shared fixture cannot. Mostly `/api/image*`: it runs no
 * image service, so the image routes answer 503 there (and the browser logs the
 * failure as a console error). That is a fixture gap, not a page defect, so the
 * smoke stubs the exact read instead of loosening an assertion for every route.
 */
async function stubRead(page: Page, path: string | RegExp, body: unknown): Promise<void> {
  await page.route(path, (route) => route.fulfill({ json: body }));
}

/** A Chat options page needs a Chat row; the fixture seeds only the private one. */
function chatRow(host: 'telegram' | 'discord', id: string, type: string, title: string) {
  const effective = { provider: 'agent', model: 'agent-model', thinking_level: 'low' };
  const saved = {
    ...(host === 'discord' ? {} : { topic_ids: ['12'] }),
    language: null,
    pause_by_members: false,
    provider: null,
    model: null,
    thinking_level: null,
    participation: null,
    group_memory: null,
    ...(host === 'discord' ? {} : { proactive_reply: null, decision_gate: null }),
    timezone: null,
    mcp: null,
    effective,
  };
  return { host_kind: host, id, runtime_chat_id: id, title, type, saved, active: saved };
}

function chatsView(host: 'telegram' | 'discord', row: unknown) {
  return {
    host_kind: host,
    revision: 'e2e-revision',
    supervised: false,
    restart_required: [],
    timezone: 'UTC',
    global_participation: null,
    global_proactive_reply: null,
    effective_global_proactive_reply: { enabled: false, base_probability: 0, increment: 0, hard_pity: 1 },
    defaults: { provider: 'agent', model: 'agent-model', thinking_level: 'low' },
    models: [{ provider: 'agent', model: 'agent-model', name: 'Agent', thinking_levels: ['off', 'low', 'high'] }],
    items: [row],
  };
}

async function stubChats(page: Page, host: 'telegram' | 'discord', row: unknown): Promise<void> {
  await page.route(`**/api/chats?host=${host}`, (route) => route.fulfill({ json: chatsView(host, row) }));
}

const ROUTES: readonly RouteCase[] = [
  { path: '/' },
  { path: '/warnings' },
  { path: '/costs' },
  { path: '/costs?range=24h' },
  { path: '/invocations' },
  { path: '/invocations/4001' },
  { path: '/contexts' },
  { path: '/contexts/2001' },
  { path: '/messages' },
  { path: '/messages/6001' },
  { path: '/alarms' },
  { path: '/recurring-alarms' },
  { path: '/memories' },
  { path: '/group-memories' },
  { path: '/dictionary' },
  { path: '/reviews' },
  { path: '/mouthpiece' },
  { path: '/search-settings' },
  { path: '/prompts' },
  { path: '/admins' },
  { path: '/chats' },
  // The Chat options page: a Telegram group, a Telegram private chat and a Discord
  // channel. The fixture seeds only the private chat, so the other two are stubbed.
  {
    path: '/chats/-100200',
    stub: (page) => stubChats(page, 'telegram', chatRow('telegram', '-100200', 'supergroup', 'Group')),
  },
  { path: '/chats/123456789' },
  {
    path: '/chats/1122334455667788990?host=discord',
    stub: (page) => stubChats(page, 'discord', chatRow('discord', '1122334455667788990', 'channel', 'Channel')),
  },
  { path: '/telegram' },
  { path: '/discord' },
  { path: '/models' },
  { path: '/providers' },
  { path: '/stickers' },
  // The shared fixture runs no image service (`/api/image` answers 503, and the
  // browser logs that as a console error), so answer the read probes with an
  // enabled service and two empty lists: the page then renders its real list
  // state instead of a fixture gap.
  {
    path: '/image-assets',
    stub: async (page) => {
      await stubRead(page, '**/api/image/status', { enabled: true, models: [] });
      await stubRead(page, /\/api\/image\/prompts\?/, { items: [], total: 0, limit: 20, offset: 0 });
      await stubRead(page, /\/api\/image\/images\?/, { items: [], total: 0, limit: 20, offset: 0 });
    },
  },
  // Same fixture gap: the settings form reads the capability status. The config
  // itself (`/api/image/config`) is served for real from the fixture's file.
  {
    path: '/image-settings',
    stub: (page) => stubRead(page, '**/api/image/status', { enabled: false, models: [] }),
  },
  // Same gap: the page reads the capability status, the prompt picker and the
  // reference-image picker's recent assets.
  {
    path: '/image-generate',
    stub: async (page) => {
      await stubRead(page, '**/api/image/status', { enabled: false, models: [] });
      await stubRead(page, /\/api\/image\/prompts\?/, { items: [], total: 0, limit: 50, offset: 0 });
      await stubRead(page, /\/api\/image\/images\?/, { items: [], total: 0, limit: 20, offset: 0 });
    },
  },
  // Same gap: the generation list (the fixture seeds no generations).
  {
    path: '/image-generations',
    stub: (page) => stubRead(page, /\/api\/image\/generations\?/, { items: [], total: 0, limit: 20, offset: 0 }),
  },
  // Same gap: the fixture seeds no generation, so the detail read is answered
  // with the smallest record the page renders (no outputs, attempts or images).
  {
    path: '/image-generations/e2e-generation',
    stub: (page) =>
      stubRead(page, '**/api/image/generations/e2e-generation', {
        id: 'e2e-generation',
        status: 'succeeded',
        source: 'panel',
        actorName: '',
        createdAt: '2024-01-01T00:00:00.000Z',
        finishedAt: null,
        snapshot: {
          authored: { authoredPrompt: '', modelId: '', aspectRatio: '', resolution: '', outputCount: 0 },
          resolvedPrompt: '',
          finalPrompt: '',
          promptAssets: [],
          imageAssets: [],
        },
        outputs: [],
        attempts: [],
        error: null,
      }),
  },
  { path: '/settings' },
  { path: '/keychain' },
  { path: '/developer' },
  { path: '/decision-gate' },
  { path: '/harness' },
  { path: '/mcp-servers' },
  { path: '/preferences' },
  { path: '/playground' },
  { path: '/api-keys' },
  // The consent page asks about one client's request; answer it instead of registering a client first.
  {
    path: '/oauth/authorize',
    landmark: 'form',
    stub: (page) =>
      stubRead(page, '**/api/oauth/pending', {
        client_id: 'mcp_e2e',
        client_name: 'E2E client',
        redirect_uri: 'http://localhost:54321/callback',
        scope: 'mcp',
        resource: 'http://localhost/mcp',
        state: null,
      }),
  },
];

interface ApiTraffic {
  /** Every `/api/` answer that is not a long-lived event stream. */
  readonly responses: { path: string; status: number }[];
  /** `/api/` requests that have neither answered nor finished. */
  readonly inflight: Set<Request>;
}

function isApiRequest(request: Request): boolean {
  try {
    return new URL(request.url()).pathname.startsWith('/api/');
  } catch {
    return false;
  }
}

/** Records the route's own API traffic, excluding streams that never end. */
function trackApiTraffic(page: Page): ApiTraffic {
  const traffic: ApiTraffic = { responses: [], inflight: new Set() };
  page.on('request', (request) => {
    if (isApiRequest(request)) {
      traffic.inflight.add(request);
    }
  });
  page.on('response', (response) => {
    if (!isApiRequest(response.request())) {
      return;
    }
    // A live-refresh stream answers once and then stays open by design: it is
    // neither a first-load answer nor something to wait for.
    if ((response.headers()['content-type'] ?? '').includes('text/event-stream')) {
      traffic.inflight.delete(response.request());
      return;
    }
    traffic.responses.push({ path: new URL(response.url()).pathname, status: response.status() });
  });
  const settle = (request: Request): void => {
    traffic.inflight.delete(request);
  };
  page.on('requestfinished', settle);
  page.on('requestfailed', settle);
  return traffic;
}

/**
 * Waits for the first load to settle: at least one `/api/` answer arrived,
 * nothing is in flight, and that stays true across two samples. The shell
 * renders as soon as the session answers, before the route issues its own
 * requests, so a single quiet sample could be the gap between the two waves.
 */
async function waitForFirstLoad(path: string, traffic: ApiTraffic): Promise<void> {
  let quietSamples = 0;
  await expect
    .poll(
      () => {
        quietSamples = traffic.inflight.size === 0 && traffic.responses.length > 0 ? quietSamples + 1 : 0;
        return quietSamples;
      },
      {
        message: `${path} never finished its first load without pending /api/ requests`,
        intervals: [100, 100, 200, 200, 500],
      },
    )
    .toBeGreaterThanOrEqual(2);
}

for (const route of ROUTES) {
  test(`${route.path} renders under the production CSP`, async ({ page }) => {
    const traffic = trackApiTraffic(page);
    const finishWatching = watchPageIssues(page);
    await route.stub?.(page);

    await page.goto(await adminUrl(route.path));
    await waitForFirstLoad(route.path, traffic);

    const landmark = route.landmark ?? 'main';
    const content = page.locator(landmark);
    await expect(content).toBeVisible();
    expect(
      await content.evaluate((element) => element.children.length),
      `${route.path} rendered an empty ${landmark}`,
    ).toBeGreaterThan(0);
    await expect(page.locator('[data-route-error]')).toHaveCount(0);

    const failed = traffic.responses.filter((response) => response.status >= 400);
    expect(failed, JSON.stringify(failed)).toEqual([]);

    const issues = finishWatching();
    expect(issues.writeApiCalls, JSON.stringify(issues.writeApiCalls)).toEqual([]);
    expect(issues.externalRequests, JSON.stringify(issues.externalRequests)).toEqual([]);
    expect(issues.consoleErrors, JSON.stringify(issues.consoleErrors)).toEqual([]);
    expect(issues.pageErrors, JSON.stringify(issues.pageErrors)).toEqual([]);
  });
}

test.describe('Chat options page sections', () => {
  test('a private chat shows only basics and MCP', async ({ page }) => {
    await page.goto(await adminUrl('/chats/123456789'));
    await expect(page.locator('[data-page-section="basic"]')).toBeVisible();
    await expect(page.locator('[data-page-section="mcp"]')).toBeVisible();
    await expect(page.locator('[data-page-section="participation"]')).toHaveCount(0);
    await expect(page.locator('[data-page-section="proactive"]')).toHaveCount(0);
    await expect(page.locator('[data-page-section="decisionGate"]')).toHaveCount(0);
    await expect(page.locator('[data-page-section="groupMemory"]')).toHaveCount(0);
  });

  test('a Telegram group shows every section', async ({ page }) => {
    await stubChats(page, 'telegram', chatRow('telegram', '-100200', 'supergroup', 'Group'));
    await page.goto(await adminUrl('/chats/-100200'));
    for (const id of ['basic', 'participation', 'proactive', 'decisionGate', 'groupMemory', 'mcp']) {
      await expect(page.locator(`[data-page-section="${id}"]`)).toBeVisible();
    }
  });

  test('a Discord channel shows no entry gate or proactive replies', async ({ page }) => {
    await stubChats(page, 'discord', chatRow('discord', '1122334455667788990', 'channel', 'Channel'));
    await page.goto(await adminUrl('/chats/1122334455667788990?host=discord'));
    await expect(page.locator('[data-page-section="basic"]')).toBeVisible();
    await expect(page.locator('[data-page-section="participation"]')).toBeVisible();
    await expect(page.locator('[data-page-section="groupMemory"]')).toBeVisible();
    await expect(page.locator('[data-page-section="mcp"]')).toBeVisible();
    await expect(page.locator('[data-page-section="proactive"]')).toHaveCount(0);
    await expect(page.locator('[data-page-section="decisionGate"]')).toHaveCount(0);
  });
});

test.describe('Costs breakdown at phone width', () => {
  test.use({ viewport: { width: 390, height: 844 } });

  test('breakdowns fit without horizontal overflow and every row cost is visible', async ({ page }) => {
    await page.goto(await adminUrl('/costs'));
    const breakdowns = page.locator('[data-cost-breakdown]');
    await expect(breakdowns).toHaveCount(2);
    for (let index = 0; index < 2; index += 1) {
      const breakdown = breakdowns.nth(index);
      await expect(breakdown.locator('table')).toBeHidden();
      const cards = breakdown.locator('[data-cost-breakdown-card]');
      await expect(cards.first()).toBeVisible();
      const count = await cards.count();
      expect(count).toBeGreaterThan(0);
      for (let cardIndex = 0; cardIndex < count; cardIndex += 1) {
        const card = cards.nth(cardIndex);
        await expect(card).toBeVisible();
        const amount = card.locator('[data-cost-amount]');
        await expect(amount).toHaveCount(1);
        await expect(amount).toBeVisible();
      }
      const box = await breakdown.evaluate((element) => {
        const rect = element.getBoundingClientRect();
        return {
          left: rect.left,
          right: rect.right,
          viewportWidth: document.documentElement.clientWidth,
          scrollWidth: element.scrollWidth,
          clientWidth: element.clientWidth,
        };
      });
      expect(box.scrollWidth, JSON.stringify(box)).toBeLessThanOrEqual(box.clientWidth);
      expect(box.left, JSON.stringify(box)).toBeGreaterThanOrEqual(0);
      expect(box.right, JSON.stringify(box)).toBeLessThanOrEqual(box.viewportWidth);
    }
  });
});

test.describe('Costs breakdown at the 480px container boundary', () => {
  test('seven-digit totals keep the cost column visible without scrolling', async ({ page }) => {
    await page.route(
      (url) => url.pathname === '/api/costs/summary',
      async (route) => {
        const response = await route.fetch();
        const summary = (await response.json()) as {
          tokens: Record<string, number>;
          by_role: Array<Record<string, unknown>>;
          by_model: Array<Record<string, unknown>>;
        };
        const huge = {
          input_tokens: 1_234_567,
          output_tokens: 98_765,
          cache_read_tokens: 9_876_543,
          cache_write_tokens: 12_345,
          agent_input_tokens: 1_200_000,
          agent_cache_read_tokens: 9_800_000,
          agent_cache_write_tokens: 10_000,
          agent_cache_hit_rate: 0.37,
          cache_hit_rate: 0.38,
          cost: 1234.56,
        };
        summary.tokens = {
          input_tokens: huge.input_tokens,
          output_tokens: huge.output_tokens,
          cache_read_tokens: huge.cache_read_tokens,
          cache_write_tokens: huge.cache_write_tokens,
        };
        for (const rows of [summary.by_role, summary.by_model]) {
          const first = rows[0];
          if (first !== undefined) {
            Object.assign(first, huge);
          }
        }
        await route.fulfill({ response, json: summary });
      },
    );

    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto(await adminUrl('/costs'));
    const breakdown = page.locator('[data-cost-breakdown]').first();
    await expect(breakdown.locator('[data-cost-breakdown-card]').first()).toBeVisible();
    const extra = 390 - (await breakdown.evaluate((element) => element.clientWidth));
    expect(extra).toBeGreaterThanOrEqual(0);
    let viewportWidth = 480 + extra;
    for (let attempt = 0; attempt < 3; attempt += 1) {
      await page.setViewportSize({ width: viewportWidth, height: 844 });
      const containerWidth = await breakdown.evaluate((element) => element.clientWidth);
      if (containerWidth >= 480) {
        break;
      }
      viewportWidth += 480 - containerWidth;
    }
    expect(await breakdown.evaluate((element) => element.clientWidth)).toBeGreaterThanOrEqual(480);
    await expect(breakdown.locator('table')).toBeVisible();
    await expect(breakdown.locator('[data-cost-breakdown-card]').first()).toBeHidden();
    const table = breakdown.locator('[data-cost-table]');
    const layout = await table.evaluate((element) => {
      const cost = element.querySelector('tbody tr td[data-cost-amount]');
      if (cost === null) {
        throw new Error('cost cell missing');
      }
      const wrap = element.getBoundingClientRect();
      const cell = cost.getBoundingClientRect();
      return {
        scrollWidth: element.scrollWidth,
        clientWidth: element.clientWidth,
        wrapRight: wrap.right,
        costRight: cell.right,
        costWidth: cell.width,
      };
    });
    expect(layout.scrollWidth, JSON.stringify(layout)).toBeLessThanOrEqual(layout.clientWidth);
    expect(layout.costWidth, JSON.stringify(layout)).toBeGreaterThan(0);
    expect(layout.costRight, JSON.stringify(layout)).toBeLessThanOrEqual(layout.wrapRight + 1);
  });
});

/** `src/routes/`: the TanStack file routes this smoke has to stay complete with. */
const ROUTES_DIR = join(import.meta.dirname, '..', 'src', 'routes');

/**
 * The path pattern one route file answers, in this app's flat-file convention:
 * `index.tsx` is `/`, `foo.tsx` is `/foo`, `foo.bar.tsx` is `/foo/bar`, and the
 * non-nested `foo_.$param.tsx` is `/foo/<one segment>`. `__root.tsx` is the shell and has no path of its own.
 */
function routePattern(file: string): RegExp {
  const base = file.slice(0, -'.tsx'.length);
  const [own, child] = base.split('_.');
  if (own === 'index') {
    return /^\/$/;
  }
  const prefix = `/${(own ?? '').split('.').map(escapeRegExp).join('/')}`;
  return child === undefined ? new RegExp(`^${prefix}$`) : new RegExp(`^${prefix}/[^/]+$`);
}

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

// No page fixture: this test only reads the route directory and the table above.
test('every file under src/routes/ has a smoke entry', () => {
  const files = readdirSync(ROUTES_DIR).filter((file) => file.endsWith('.tsx') && file !== '__root.tsx');
  // An unreadable or emptied directory would otherwise pass the check below.
  expect(files.length, `no route files found in ${ROUTES_DIR}`).toBeGreaterThan(0);
  const missing = files.filter((file) => {
    const pattern = routePattern(file);
    return !ROUTES.some((route) => pattern.test(route.path));
  });
  expect(missing, `route files with no entry in ROUTES: ${missing.join(', ')}`).toEqual([]);
});
