/**
 * Chats-page screenshots: the group Chat's options page sections.
 *
 * The sections exist only for groups, so every test drives the docs seed's group
 * Chat (store row plus allowlist entry, see `e2e/server-docs.ts`). Each state
 * is saved through the options page, read back through `/api/chats`, and then
 * opened again for the shot: what the image shows is the stored value, not the
 * draft.
 */
import type { Locator, Page } from '@playwright/test';
import { adminUrl } from '../e2e/helpers.ts';
import { DOCS_IDS } from '../e2e/server-docs-ids.ts';
import type { ChatEntry, ChatsView } from '../src/lib/api/chats.ts';
import { captureScreenshot } from './capture.ts';
import { apiJson, expect, test } from './fixtures.ts';
import { type DocsLabels, docsLabels } from './labels.ts';

const GROUP = DOCS_IDS.groupChatHostId.toString();

async function chatsView(page: Page): Promise<ChatsView> {
  return await apiJson<ChatsView>(page, await adminUrl('/api/chats'));
}

function savedChat(view: ChatsView): ChatEntry['saved'] {
  const chat = view.items.find((item) => item.id === GROUP);
  expect(chat, `Chat ${GROUP} is missing from the allowlist`).toBeDefined();
  return chat?.saved ?? null;
}

function groupRow(page: Page) {
  return page.locator('table tbody tr').filter({ hasText: GROUP });
}

/** Opens the group Chat's options page and returns one section's region. */
async function openChatOptions(page: Page, labels: DocsLabels, sectionId: string): Promise<Locator> {
  await page.goto(await adminUrl('/chats'));
  const row = groupRow(page);
  await expect(row).toBeVisible();
  await row.locator('[data-testid="chat-edit"]').click();
  await expect(page).toHaveURL(new RegExp(`/chats/${GROUP}`));
  await expect(page.getByRole('heading', { name: labels.chats.optionsTitle, exact: true })).toBeVisible();
  const section = page.locator(`[data-page-section="${sectionId}"]`);
  await expect(section).toBeVisible();
  return section;
}

async function save(page: Page, labels: DocsLabels): Promise<void> {
  await page.locator('button[type="submit"]').click();
  await expect(page.locator('#chat-options-status')).toContainText(labels.chats.optionsUnchanged);
}

test('chats/active-hours-ask-only', async ({ page, docLocale }) => {
  const labels = docsLabels(docLocale);
  let section = await openChatOptions(page, labels, 'participation');
  await expect(section.getByRole('radio', { name: labels.chats.activeHours.unrestricted })).toBeChecked();
  await section.getByRole('radio', { name: labels.chats.activeHours.askOnly, exact: true }).click();
  await save(page, labels);

  expect(savedChat(await chatsView(page))?.participation).toEqual({ ask_only: true });
  await page.goto(await adminUrl('/chats'));
  await expect(groupRow(page)).toContainText(labels.chats.activeHours.askOnly);

  // Reopened: the radio shows the mode the server stored.
  section = await openChatOptions(page, labels, 'participation');
  await expect(section.getByRole('radio', { name: labels.chats.activeHours.askOnly, exact: true })).toBeChecked();
  await expect(page.locator('[data-koi-toast]')).toHaveCount(0);

  await captureScreenshot(page, docLocale, 'chats/active-hours-ask-only', section);
});

test('chats/proactive-reply', async ({ page, docLocale }) => {
  const labels = docsLabels(docLocale);
  let section = await openChatOptions(page, labels, 'proactive');
  await section.getByRole('radio', { name: labels.chats.proactive.custom, exact: true }).click();
  await section.getByLabel(labels.chats.proactive.base, { exact: true }).fill('25');
  await section.getByLabel(labels.chats.proactive.increment, { exact: true }).fill('5');
  await section.getByLabel(labels.chats.proactive.pity, { exact: true }).fill('4');
  await save(page, labels);

  expect(savedChat(await chatsView(page))?.proactive_reply).toEqual({
    enabled: true,
    base_probability: 0.25,
    increment: 0.05,
    hard_pity: 4,
  });
  // The row follows the same query the page reads: wait for the saved summary
  // so reopening cannot mount the form on the pre-save view.
  await page.goto(await adminUrl('/chats'));
  await expect(groupRow(page)).toContainText(labels.chats.proactive.summary(25, 5, 4));

  section = await openChatOptions(page, labels, 'proactive');
  await expect(section.getByRole('radio', { name: labels.chats.proactive.custom, exact: true })).toBeChecked();
  await expect(section.getByLabel(labels.chats.proactive.base, { exact: true })).toHaveValue('25');
  await expect(section.getByLabel(labels.chats.proactive.pity, { exact: true })).toHaveValue('4');
  await expect(page.locator('[data-koi-toast]')).toHaveCount(0);

  await captureScreenshot(page, docLocale, 'chats/proactive-reply', section);
});

test('chats/entry-gate-override', async ({ page, docLocale }) => {
  const labels = docsLabels(docLocale);
  const question = docLocale === 'zh-CN' ? '这个群希望被回复吗？' : 'Would this group want a reply?';
  // A Chat override may enable the gate only when the global key exists; the
  // global form stores it in the keychain, which is a real config write.
  await page.goto(await adminUrl('/'));
  await page.evaluate(async () => {
    const view = (await (await fetch('/api/decision-gate')).json()) as { revision: string };
    const response = await fetch('/api/decision-gate', {
      method: 'PUT',
      headers: { 'content-type': 'application/json', 'if-match': view.revision },
      body: JSON.stringify({ api_key: 'docs-chat-gate-key' }),
    });
    if (!response.ok) {
      throw new Error(`Seeding the global gate key failed: ${response.status}`);
    }
  });

  let section = await openChatOptions(page, labels, 'decisionGate');
  await section.getByRole('checkbox', { name: labels.chats.entryGate.setEnabled, exact: true }).check();
  await section.getByRole('switch', { name: labels.tuning.gate.enabled, exact: true }).check();
  await section.getByRole('checkbox', { name: labels.chats.entryGate.setMode, exact: true }).check();
  await section.getByLabel(labels.chats.entryGate.mode, { exact: true }).selectOption('enforce');
  await section.getByRole('checkbox', { name: labels.chats.entryGate.setThreshold, exact: true }).check();
  await section.getByLabel(labels.chats.entryGate.threshold, { exact: true }).fill('0.8');
  await section.getByRole('checkbox', { name: labels.chats.entryGate.setQuestion, exact: true }).check();
  await section.getByLabel(labels.chats.entryGate.question, { exact: true }).fill(question);
  await save(page, labels);

  expect(savedChat(await chatsView(page))?.decision_gate).toEqual({
    enabled: true,
    mode: 'enforce',
    threshold: 0.8,
    instructions: question,
  });
  await page.goto(await adminUrl('/chats'));
  await expect(groupRow(page)).toContainText(labels.chats.entryGate.enforceSummary);

  section = await openChatOptions(page, labels, 'decisionGate');
  await expect(section.getByLabel(labels.chats.entryGate.threshold, { exact: true })).toHaveValue('0.8');
  await expect(section.getByLabel(labels.chats.entryGate.question, { exact: true })).toHaveValue(question);
  await expect(page.locator('[data-koi-toast]')).toHaveCount(0);

  await captureScreenshot(page, docLocale, 'chats/entry-gate-override', section);
});
