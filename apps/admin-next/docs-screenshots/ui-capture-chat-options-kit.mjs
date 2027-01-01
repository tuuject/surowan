/**
 * Ids, navigation and form steps shared by the Chat options scenes
 * (`ui-capture-chat-options.mjs`) and recorded flows
 * (`ui-capture-chat-options-flows.mjs`). The fixture they assume is described in
 * the scenes file.
 */
import { strict as assert } from 'node:assert';
import { expect } from '@playwright/test';
import { DISCORD_GENERAL } from '../e2e/server-discord.ts';
import { DOCS_IDS } from '../e2e/server-docs-ids.ts';
import { skip } from './ui-capture-skip.mjs';

/** The docs seed's group Chat (`E2E_SEED_LOCALE` adds it to the allowlist and the store). */
export const GROUP = DOCS_IDS.groupChatHostId.toString();
/** The shared fixture's Chat, cloned into the one private Chat the fixture lacks. */
const PRIVATE_SOURCE = '123456789';
/** The private Chat `stubPrivateChat` adds: a positive id and `type: 'private'`. */
export const PRIVATE = '5566778899';
/** The Discord channel `E2E_DISCORD=1` seeds with `at_only` and a group memory. */
export const CHANNEL = DISCORD_GENERAL;
/** The id the not-found scene opens: no Chat carries it in any fixture. */
export const MISSING = '999999999';

const hostSearch = (host) => (host === 'discord' ? '?host=discord' : '?host=');

/** The row-menu labels the per-Chat editors carry; matched by pattern so a renamed label still pairs. */
const MENU_ITEM = {
  participation: /活跃|关键词|唤醒|active hours|keyword/i,
  proactive: /主动回复|proactive/i,
  decisionGate: /入场闸门|entry gate/i,
  groupMemory: /群聊记忆|group memory/i,
  mcp: /MCP/i,
};

/** Opens the Chats list on one host and waits for the rows. */
export async function openChats(page, host = 'telegram') {
  await page.goto(`/chats${host === 'discord' ? '?host=discord' : ''}`);
  await page.getByRole('main').waitFor();
  await page.locator('[data-testid="chat-edit"]:visible').first().waitFor();
}

/**
 * Which surface this revision has: `page` when the row's edit control is a
 * link to the sectioned page, `dialog` when it is a button that opens a dialog.
 */
async function editKind(page) {
  const edit = page.locator('[data-testid="chat-edit"]:visible').first();
  await edit.waitFor();
  const tag = await edit.evaluate((element) => element.tagName);
  assert(tag === 'A' || tag === 'BUTTON', `unexpected edit control: <${tag}>`);
  return tag === 'A' ? 'page' : 'dialog';
}

/** The visible row (table row or phone card) that carries one Chat's id. */
function chatRow(page, id) {
  return page.locator('tbody tr:visible, li[data-chat-card]:visible').filter({ hasText: id }).first();
}

/** Opens the row menu of one Chat and leaves it open. */
export async function openRowMenu(page, id) {
  const row = chatRow(page, id);
  await expect(row).toBeVisible();
  await row.getByRole('button', { name: /更多操作|more actions/i }).click();
  await page.getByRole('menuitem').first().waitFor();
}

/** Unfolds the read-only list of everything one row configures. */
export async function openRowDetails(page, id) {
  const row = chatRow(page, id);
  await expect(row).toBeVisible();
  // The table's expander and the phone card's button; the row menu's trigger is a popup.
  await row.locator('button[aria-expanded]:not([aria-haspopup])').first().click();
  const details = page.locator('[data-chat-details]:visible').first();
  await expect(details).toBeVisible();
  await details.scrollIntoViewIfNeeded();
}

/** Opens one Chat's editor on the dialog revision: the pencil, or a row-menu item. */
async function openDialog(page, id, feature) {
  const row = chatRow(page, id);
  await expect(row).toBeVisible();
  if (feature === 'basic') {
    await row.getByTestId('chat-edit').click();
  } else {
    await row.getByRole('button', { name: /更多操作|more actions/i }).click();
    await page.getByRole('menuitem', { name: MENU_ITEM[feature] }).first().click();
  }
  const dialog = page.getByRole('dialog');
  await expect(dialog).toBeVisible();
  return dialog;
}

/** Opens the sectioned options page and returns the requested section. */
export async function openSection(page, id, section, host = 'telegram') {
  await page.goto(`/chats/${encodeURIComponent(id)}${hostSearch(host)}`);
  await page.getByRole('main').waitFor();
  const target = page.locator(`[data-page-section="${section}"]`);
  await expect(target).toBeVisible();
  await target.scrollIntoViewIfNeeded();
  return target;
}

/**
 * One paired scene: on the dialog revision open the editor, on the page
 * revision open the section. Returns the locator the scene should edit.
 */
export async function editorScope(page, { id, section, feature, host = 'telegram' }) {
  await openChats(page, host);
  if ((await editKind(page)) === 'page') {
    return await openSection(page, id, section, host);
  }
  return await openDialog(page, id, feature);
}

/** Skips an after-only scene when the running revision has no options page. */
export async function requireOptionsPage(page, host, reason) {
  await openChats(page, host);
  if ((await editKind(page)) !== 'page') {
    skip(reason);
  }
}

/** Two custom periods plus two trigger keywords, in a dialog or on the page. */
export async function setCustomParticipation(scope) {
  await scope.getByRole('radio', { name: /自定义活跃时段|custom (?:active )?periods/i }).check();
  const add = scope.getByRole('button', { name: /添加时段|add (?:active )?period/i });
  await add.click();
  await add.click();
  await scope.getByLabel(/开始 1|start 1/i).fill('08:30');
  await scope.getByLabel(/结束 2|end 2/i).fill('20:00');
  const keyword = scope.getByRole('textbox', { name: /触发关键词|trigger keyword/i });
  await keyword.fill('发布');
  await keyword.press('Enter');
  await keyword.fill('版本');
  await keyword.press('Enter');
  await expect(scope.getByText('发布', { exact: true })).toBeVisible();
}

/** A custom proactive schedule, in a dialog or on the page. */
export async function setCustomProactive(scope) {
  await scope.getByRole('radio', { name: /自定义本群参数|custom/i }).check();
  await scope.getByLabel(/第一次被选中的机会|base probability/i).fill('25');
  await scope.getByLabel(/每次未命中后增加|increment/i).fill('10');
  await scope.getByLabel(/最多连续尝试次数|pity/i).fill('5');
}

/** Overrides one entry-gate field, in a dialog or on the page. */
export async function overrideGateThreshold(scope) {
  await scope.getByRole('checkbox', { name: /为会话单独设置阈值|override.*threshold/i }).check();
  await scope.getByLabel(/^阈值$|^threshold$/i).fill('0.4');
}

/** Turns group memory on with a non-default idle window, in a dialog or on the page. */
export async function enableGroupMemory(scope) {
  const toggle = scope.getByRole('switch').first();
  if (!(await toggle.isChecked())) {
    await toggle.check();
  }
  await scope.getByLabel(/静默分钟数|idle minutes/i).fill('45');
}

/** Explicit MCP bindings with one server's tools narrowed, in a dialog or on the page. */
export async function bindMcpNarrowed(scope) {
  await scope.getByRole('radio', { name: /^显式绑定$|^explicit/i }).check();
  await scope.getByRole('switch', { name: /绑定 stdio-fixture|bind stdio-fixture/i }).click();
  await scope.getByRole('radio', { name: /^选定工具$|^selected tools/i }).check();
  // The narrowed selection starts empty; pick two of the three advertised tools.
  await scope.getByRole('checkbox', { name: 'echo', exact: true }).check();
  await scope.getByRole('checkbox', { name: 'images', exact: true }).check();
  await expect(scope.getByRole('checkbox', { name: 'wait', exact: true })).not.toBeChecked();
}

/**
 * The fixture only has a group Chat, so the private-Chat scenes add one: the
 * shared row cloned with a positive id and `type: 'private'`. Same body in both
 * phases, and the clone is never written back.
 */
export async function stubPrivateChat(page) {
  await page.route(/\/api\/chats\?/, async (route) => {
    if (new URL(route.request().url()).searchParams.get('host') !== 'telegram') {
      await route.fallback();
      return;
    }
    if (route.request().method() !== 'GET') {
      await route.fallback();
      return;
    }
    const response = await route.fetch();
    const body = await response.json();
    const source = (body.items ?? []).find((item) => item.id === PRIVATE_SOURCE);
    if (source !== undefined && !(body.items ?? []).some((item) => item.id === PRIVATE)) {
      body.items.push({
        ...source,
        id: PRIVATE,
        runtime_chat_id: PRIVATE,
        title: '私聊示例',
        type: 'private',
        saved: source.saved === null ? null : { ...source.saved, topic_ids: null },
        active: source.active === null ? null : { ...source.active, topic_ids: null },
      });
    }
    await route.fulfill({
      status: response.status(),
      contentType: 'application/json',
      body: JSON.stringify(body),
    });
  });
}

/**
 * Answers a save on the options page as if it had been applied, without writing
 * anything: the response is the current list, so the next variant of the scene
 * starts from the same state.
 */
export async function stubChatSave(page) {
  await page.route(/\/api\/chats\/[^?]+\?/, async (route) => {
    if (route.request().method() !== 'PATCH') {
      await route.fallback();
      return;
    }
    const host = new URL(route.request().url()).searchParams.get('host') ?? 'telegram';
    const list = await page.request.get(`/api/chats?host=${host}`);
    await route.fulfill({
      json: { ...(await list.json()), apply: { applied: ['chat'], restart_required: [], rejected: [] } },
    });
  });
}

/**
 * Makes the fixture's stdio server a wildcard over the tools it advertises, so
 * the explicit binding editor has more than one tool to narrow to. Same body in
 * both phases; writes fall through untouched.
 */
export async function widenMcpTools(page) {
  await page.route('**/api/mcp-servers*', async (route) => {
    if (route.request().method() !== 'GET') {
      await route.fallback();
      return;
    }
    const response = await route.fetch();
    const body = await response.json();
    const servers = (body.servers ?? []).map((server) =>
      server.alias === 'stdio-fixture'
        ? {
            ...server,
            tools: '*',
            advertised_tools: ['echo', 'wait', 'images'].map((name) => ({
              name,
              description: null,
              input_schema: { type: 'object' },
              exposed: true,
              policy: { read_only: true, timeout_seconds: 20 },
            })),
          }
        : server,
    );
    await route.fulfill({
      status: response.status(),
      contentType: 'application/json',
      body: JSON.stringify({ ...body, servers }),
    });
  });
}
