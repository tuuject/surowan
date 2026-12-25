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
}

async function createGroup(page: import('@playwright/test').Page, id: string): Promise<void> {
  const view = (await (await page.request.get(await adminUrl('/api/chats'))).json()) as ChatsView;
  const response = await page.request.post(await adminUrl('/api/chats'), {
    headers: { 'if-match': view.revision },
    data: { id, topic_ids: null, provider: null, model: null, thinking_level: 'low' },
  });
  expect(response.ok(), `creating ${id} failed: ${response.status()}`).toBe(true);
}

async function setParticipation(
  page: import('@playwright/test').Page,
  id: string,
  body: Record<string, unknown>,
): Promise<void> {
  const view = (await (await page.request.get(await adminUrl('/api/chats'))).json()) as ChatsView;
  const response = await page.request.put(await adminUrl(`/api/chats/${id}/participation`), {
    headers: { 'if-match': view.revision },
    data: body,
  });
  expect(response.ok(), `setting participation on ${id} failed: ${response.status()}`).toBe(true);
}

/** The form settled (its fields are unlocked) and has no draft left to submit. */
async function expectNothingToSave(page: import('@playwright/test').Page): Promise<void> {
  await expect(page.locator('#chat-thinking')).toBeEnabled();
  await expect(page.locator('button[type="submit"]')).toBeDisabled();
}

/** The action bar's other button: it discards the draft, or reloads after a conflict or a failed apply. */
function discardButton(page: import('@playwright/test').Page): import('@playwright/test').Locator {
  return page.locator('button:has(+ button[type="submit"])');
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
  const saved = page.waitForResponse(
    (response) => response.url().includes('/api/chats/') && response.request().method() === 'PATCH',
  );
  await page.locator('button[type="submit"]').click();
  expect((await saved).ok()).toBe(true);
  await expectNothingToSave(page);

  expect(patches).toHaveLength(1);
  const body = patches[0] as Record<string, unknown>;
  expect(Object.keys(body).sort()).toEqual(['participation', 'settings']);
  expect(body.participation).toEqual({ trigger_keywords: ['值班'] });
  expect(body.settings).toMatchObject({ thinking_level: 'high' });

  // Reloading shows the stored values.
  await page.reload();
  await expect(page.locator('#chat-thinking')).toHaveValue('high');
  await expect(page.locator('[data-page-section="participation"] li:has-text("值班")')).toBeVisible();
});

test('a double click on save sends one PATCH', async ({ page }) => {
  const group = '-100992';
  await createGroup(page, group);
  let patches = 0;
  await page.route('**/api/chats/*', async (route) => {
    if (route.request().method() === 'PATCH') {
      patches += 1;
    }
    await route.continue();
  });
  await page.goto(await adminUrl(`/chats/${group}`));
  await page.locator('#chat-thinking').selectOption('high');
  await page.locator('button[type="submit"]').dblclick();
  await expectNothingToSave(page);
  // A duplicate would answer 409, and its error would replace the clean state.
  await expect(page.getByRole('alert')).toHaveCount(0);
  expect(patches).toBe(1);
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
  await page.route('**/api/chats?host=telegram', (route) =>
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

test('a basic edit made before the gate loads and a gate edit after it both save', async ({ page }) => {
  const id = '-100997';
  await createGroup(page, id);
  const gateRelease = Promise.withResolvers<void>();
  await page.route('**/api/decision-gate*', async (route) => {
    await gateRelease.promise;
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
  await page.route('**/api/mcp-servers*', (route) =>
    route.fulfill({ json: { revision: 'r', live: true, servers: [], unbound_chat_ids: [] } }),
  );

  await page.goto(await adminUrl(`/chats/${id}`));
  // Edit the basic section while the gate query is still held.
  await page.locator('#chat-thinking').selectOption('high');
  gateRelease.resolve();
  const gate = page.locator('[data-page-section="decisionGate"]');
  await expect(gate.locator('input[type="number"]').first()).toHaveValue('0.5');
  // Now the gate has loaded: override its threshold.
  await gate.locator('[role="checkbox"]').nth(2).check();
  await gate.locator('input[type="number"]').first().fill('0.9');

  const patches: unknown[] = [];
  await page.route('**/api/chats/*', async (route) => {
    if (route.request().method() === 'PATCH') {
      patches.push(route.request().postDataJSON());
    }
    await route.continue();
  });
  const savedResponse = page.waitForResponse(
    (response) => response.url().includes('/api/chats/') && response.request().method() === 'PATCH',
  );
  await page.locator('button[type="submit"]').click();
  const response = await savedResponse;
  expect(response.ok(), await response.text()).toBe(true);
  expect(patches).toHaveLength(1);
  const body = patches[0] as Record<string, unknown>;
  expect(Object.keys(body).sort()).toEqual(['decision_gate', 'settings']);
  expect(body.settings).toMatchObject({ thinking_level: 'high' });
  expect(body.decision_gate).toEqual({ threshold: 0.9 });
});

test('adding a keyword clears the input and shows the chip', async ({ page }) => {
  const group = '-100996';
  await createGroup(page, group);
  await setParticipation(page, group, { active_windows: [{ start: '09:00', end: '18:00' }] });
  await page.goto(await adminUrl(`/chats/${group}`));
  const participation = page.locator('[data-page-section="participation"]');
  await expect(participation).toBeVisible();

  const keyword = participation.locator('input:not([type="time"]):not([type="radio"])').first();
  await keyword.fill('值班');
  await keyword.press('Enter');
  await expect(keyword).toHaveValue('');
  await expect(participation.locator('li:has-text("值班")')).toBeVisible();
});

test('a half-typed window row stays instead of disappearing', async ({ page }) => {
  const group = '-100994';
  await createGroup(page, group);
  await setParticipation(page, group, { active_windows: [{ start: '09:00', end: '18:00' }] });
  await page.goto(await adminUrl(`/chats/${group}`));
  const participation = page.locator('[data-page-section="participation"]');
  await expect(participation).toBeVisible();

  await participation.getByTestId('add-window').click();
  const starts = participation.locator('input[type="time"]');
  await expect(starts).toHaveCount(4);
  await starts.nth(2).fill('');
  await expect(participation.locator('input[type="time"]')).toHaveCount(4);
  await expect(participation.getByRole('alert')).toBeVisible();
});

test('a failed background refresh keeps the draft', async ({ page }) => {
  await page.goto(await adminUrl('/chats/123456789'));
  await expect(page.locator('[data-page-section="basic"]')).toBeVisible();
  await page.locator('#chat-thinking').selectOption('high');
  // The save fails, which invalidates the Chats query; the refetch then fails
  // too. The draft must survive both.
  await page.route('**/api/chats/*', (route) =>
    route.request().method() === 'PATCH' ? route.fulfill({ status: 500, json: { error: 'boom' } }) : route.continue(),
  );
  const failedRead = page.waitForResponse(
    (response) => response.url().includes('/api/chats?host=telegram') && response.status() === 500,
  );
  await page.route('**/api/chats?host=telegram', (route) => route.fulfill({ status: 500, json: { error: 'boom' } }));
  await page.locator('button[type="submit"]').click();
  await failedRead;
  await expect(page.locator('#chat-thinking')).toHaveValue('high');
  await expect(page.locator('[data-page-section="basic"]')).toBeVisible();
});

test('a background refresh does not move the untouched sections of a draft', async ({ page }) => {
  const group = '-100993';
  const title = 'Renamed while editing';
  await createGroup(page, group);
  await page.goto(await adminUrl(`/chats/${group}`));
  await expect(page.locator('#chat-thinking')).toHaveValue('low');
  const participation = page.locator('[data-page-section="participation"]');
  await participation.locator('input:not([type="time"]):not([type="radio"])').first().fill('值班');

  // The save fails, which refetches the Chats query: by then another writer has
  // changed this Chat's title, thinking level and group memory.
  await page.route('**/api/chats/*', (route) =>
    route.request().method() === 'PATCH' ? route.fulfill({ status: 500, json: { error: 'boom' } }) : route.continue(),
  );
  await page.route('**/api/chats?host=telegram', async (route) => {
    const response = await route.fetch();
    const view = await response.json();
    for (const item of view.items) {
      if (item.id === group) {
        item.title = title;
        item.saved.thinking_level = 'high';
        item.saved.group_memory = { enabled: true, idle_minutes: 45 };
      }
    }
    await route.fulfill({ response, json: { ...view, revision: 'another-writer' } });
  });
  await page.locator('button[type="submit"]').click();

  // The header follows the live snapshot, so the refetch has been rendered; the
  // sections still show the snapshot the draft started from.
  await expect(page.locator(`span:text-is("${title}")`).first()).toBeVisible();
  const memory = page.locator('[data-page-section="groupMemory"] [role="switch"]').first();
  await expect(page.locator('#chat-thinking')).toHaveValue('low');
  await expect(memory).not.toBeChecked();

  // Without a draft the page follows the live snapshot again.
  await discardButton(page).click();
  await expect(page.locator('#chat-thinking')).toHaveValue('high');
  await expect(memory).toBeChecked();
});

test('a failed read-back leaves Reload clickable and the save locked until it recovers', async ({ page }) => {
  await page.goto(await adminUrl('/chats/123456789'));
  await expect(page.locator('[data-page-section="basic"]')).toBeVisible();
  await page.locator('#chat-thinking').selectOption('high');

  // The write reached the file: once reads work again they return a level that
  // is neither the old snapshot's nor the draft's.
  let failReads = true;
  await page.route('**/api/chats?host=telegram', async (route) => {
    if (failReads) {
      await route.fulfill({ status: 500, json: { error: 'boom' } });
      return;
    }
    const response = await route.fetch();
    const view = await response.json();
    for (const item of view.items) {
      if (item.id === '123456789') {
        item.saved.thinking_level = 'low';
      }
    }
    await route.fulfill({ response, json: view });
  });
  await page.route('**/api/chats/*', (route) =>
    route.request().method() === 'PATCH'
      ? route.fulfill({
          status: 409,
          json: { error: 'model_unusable', message: 'saved but not applied', file_written: true },
        })
      : route.continue(),
  );

  const failedRead = page.waitForResponse(
    (response) => response.url().includes('/api/chats?host=telegram') && response.status() === 500,
  );
  await page.locator('button[type="submit"]').click();
  await failedRead;
  // The read-back failed: Reload is clickable, while the draft stays visible in
  // locked fields and cannot be saved.
  const reload = discardButton(page);
  await expect(reload).toBeEnabled();
  await expect(page.locator('#chat-thinking')).toBeDisabled();
  await expect(page.locator('#chat-thinking')).toHaveValue('high');
  await expect(page.locator('button[type="submit"]')).toBeDisabled();

  // The read-back recovers: Reload shows the written value and drops the draft.
  failReads = false;
  await reload.click();
  await expect(page.locator('#chat-thinking')).toHaveValue('low');
  await expectNothingToSave(page);
});
