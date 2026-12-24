import { expect } from '@playwright/test';
import { adminUrl, test } from './helpers.ts';

/**
 * The Chat options page's combined save: one PATCH carries only the sections
 * the user touched, the gate and MCP sections render from their own queries,
 * and a failed background refresh keeps the draft.
 */
test.use({ signedIn: true });

interface ChatsView {
  readonly revision: string;
  readonly items: readonly { readonly id: string }[];
}

async function createGroup(page: import('@playwright/test').Page, id: string): Promise<void> {
  const view = (await (await page.request.get(await adminUrl('/api/chats'))).json()) as ChatsView;
  const response = await page.request.post(await adminUrl('/api/chats'), {
    headers: { 'if-match': view.revision },
    data: { id, topic_ids: null, provider: null, model: null, thinking_level: 'low' },
  });
  expect(response.ok(), `creating ${id} failed: ${response.status()}`).toBe(true);
}

test('one save on a group sends exactly one PATCH with only the edited sections', async ({ page }) => {
  const group = '-100999';
  await createGroup(page, group);
  const patches: unknown[] = [];
  await page.route('**/api/chats/*', async (route) => {
    if (route.request().method() === 'PATCH') {
      patches.push(route.request().postDataJSON());
    }
    await route.continue();
  });

  await page.goto(await adminUrl(`/chats/${group}`));
  await expect(page.locator('[data-page-section="basic"]')).toBeVisible();
  await page.locator('#chat-thinking').selectOption('high');
  const keyword = page
    .locator('[data-page-section="participation"] input:not([type="time"]):not([type="radio"])')
    .first();
  await keyword.fill('值班');
  await page.locator('button[type="submit"]').click();

  await expect.poll(() => patches.length).toBe(1);
  const body = patches[0] as Record<string, unknown>;
  expect(Object.keys(body).sort()).toEqual(['participation', 'settings']);
  expect(body.participation).toEqual({ trigger_keywords: ['值班'] });
  expect(body.settings).toMatchObject({ thinking_level: 'high' });
});

test('the gate and MCP sections render their saved values while their queries are slow', async ({ page }) => {
  const id = '-100998';
  const effective = { provider: 'agent', model: 'agent-model', thinking_level: 'low' };
  const saved = {
    topic_ids: null,
    language: null,
    provider: null,
    model: null,
    thinking_level: null,
    participation: null,
    group_memory: null,
    proactive_reply: null,
    decision_gate: { enabled: true, threshold: 0.8 },
    timezone: null,
    mcp: [{ server: 'srv', tools: ['tool'] }],
    effective,
  };
  await page.route('**/api/chats*', (route) =>
    route.fulfill({
      json: {
        host_kind: 'telegram',
        revision: 'r',
        supervised: false,
        restart_required: [],
        timezone: 'UTC',
        global_participation: null,
        global_proactive_reply: null,
        effective_global_proactive_reply: { enabled: false, base_probability: 0, increment: 0, hard_pity: 1 },
        defaults: effective,
        models: [{ provider: 'agent', model: 'agent-model', name: 'Agent', thinking_levels: ['off', 'low', 'high'] }],
        items: [
          { host_kind: 'telegram', id, runtime_chat_id: id, title: 'Group', type: 'supergroup', saved, active: saved },
        ],
      },
    }),
  );
  await page.route('**/api/mcp-servers*', async (route) => {
    await new Promise((resolve) => setTimeout(resolve, 1200));
    await route.fulfill({
      json: {
        revision: 'r',
        live: true,
        servers: [
          {
            alias: 'srv',
            transport: 'stdio',
            exposure: 'all',
            description: null,
            skills_enabled: false,
            skills: [],
            skills_error: null,
            state: null,
            connection: { status: 'disconnected' },
            tools: '*',
            payload_max_bytes: 1024,
            result_max_bytes: 1024,
            tool_policies: null,
            default_tool_policy: null,
            advertised_tools: [{ name: 'tool', description: null, input_schema: null, exposed: true, policy: null }],
            bound_chats: [],
          },
        ],
        unbound_chat_ids: [],
      },
    });
  });
  await page.route('**/api/decision-gate*', async (route) => {
    await new Promise((resolve) => setTimeout(resolve, 1200));
    await route.fulfill({
      json: {
        revision: 'r',
        saved: {
          enabled: false,
          mode: 'shadow',
          threshold: 0.5,
          history_messages: 10,
          pending_messages: 3,
          instructions: 'Ask.',
          model: 'agent-model',
          base_url: 'https://example.test',
          timeout_ms: 3000,
        },
        active: {
          enabled: false,
          mode: 'shadow',
          threshold: 0.5,
          history_messages: 10,
          pending_messages: 3,
          instructions: 'Ask.',
          model: 'agent-model',
          base_url: 'https://example.test',
          timeout_ms: 3000,
        },
        key_configured: true,
      },
    });
  });

  await page.goto(await adminUrl(`/chats/${id}`));
  const gate = page.locator('[data-page-section="decisionGate"]');
  await expect(gate.locator('input[type="number"]').first()).toHaveValue('0.8');
  const mcp = page.locator('[data-page-section="mcp"]');
  await expect(mcp.locator('[role="switch"]').first()).toBeChecked();
});

test('a failed background refresh keeps the draft', async ({ page }) => {
  await page.goto(await adminUrl('/chats/123456789'));
  await expect(page.locator('[data-page-section="basic"]')).toBeVisible();
  await page.locator('#chat-thinking').selectOption('high');
  // Fail every later Chats read, then ask React Query to refetch on focus.
  await page.route('**/api/chats*', (route) => route.fulfill({ status: 500, json: { error: 'boom' } }));
  await page.evaluate(() => {
    window.dispatchEvent(new Event('focus'));
    document.dispatchEvent(new Event('visibilitychange'));
  });
  await expect(page.locator('#chat-thinking')).toHaveValue('high');
  await expect(page.locator('[data-page-section="basic"]')).toBeVisible();
});
