/**
 * First-bot screenshots: the Chat allowlist and the Telegram page in both
 * token states.
 *
 * The fixture config already references a `telegram` keychain entry, so a
 * fresh server starts "token configured". The empty state is reached the way
 * an operator reaches it: the Clear token dialog. The connection status comes
 * from the E2E fixture hook that moves the connection registry (this process
 * runs no live connection manager) — the page then polls and renders it.
 *
 * The allowlist runs first: it shares the file's server, and a config write
 * (the token clear at the end) leaves the fixture's known `admin.port` restart
 * entry pending, which the Chats page would then show as a banner.
 */
import { docsSeedText } from '../e2e/docs-locale.ts';
import { adminUrl, e2eFetch } from '../e2e/helpers.ts';
import { DOCS_IDS } from '../e2e/server-docs-ids.ts';
import { captureScreenshot } from './capture.ts';
import { expect, test } from './fixtures.ts';
import { docsLabels } from './labels.ts';

interface TelegramView {
  readonly token_configured: boolean;
  readonly token_source?: { readonly kind: string; readonly name?: string } | null;
  readonly status: { readonly status: string };
}

async function setConnection(status: 'connected' | 'disabled'): Promise<void> {
  await e2eFetch('/telegram-connection', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ status }),
  });
}

test('first-bot/chat-allowlist', async ({ page, docLocale }) => {
  const labels = docsLabels(docLocale);
  const seed = docsSeedText(docLocale);
  await page.goto(await adminUrl('/chats'));
  await expect(page.getByRole('heading', { name: labels.chats.title, exact: true })).toBeVisible();

  const row = page.locator('table tbody tr').filter({ hasText: '123456789' });
  await expect(row).toBeVisible();
  await expect(row).toContainText(seed.chatTitle);
  await expect(row).toContainText(labels.chats.active);
  // The docs seed also allowlists the group Chat the per-Chat dialogs document;
  // the private Chat stays the first row.
  const group = page.locator('table tbody tr').filter({ hasText: DOCS_IDS.groupChatHostId.toString() });
  await expect(group).toContainText(seed.groupChatTitle);
  await expect(page.locator('table tbody tr')).toHaveCount(2);

  await captureScreenshot(page, docLocale, 'first-bot/chat-allowlist');
});

test('first-bot/telegram-connected', async ({ page, docLocale }) => {
  const labels = docsLabels(docLocale);
  await page.goto(await adminUrl('/telegram'));
  await expect(page.getByRole('heading', { name: labels.telegram.title, exact: true })).toBeVisible();

  // The documented flow sets the token on this page. The value is a placeholder
  // that never leaves the fixture; the form must accept and persist it.
  await page.getByLabel(labels.telegram.tokenLabel, { exact: true }).fill('123456:DOCS-EXAMPLE-TOKEN');
  await page.locator('#telegram-token-name').fill('docs-telegram');
  await expect(page.getByRole('button', { name: labels.telegram.save, exact: true })).toBeEnabled();
  const savedResponsePromise = page.waitForResponse(
    (response) => response.request().method() === 'PATCH' && new URL(response.url()).pathname === '/api/telegram',
  );
  await page.getByRole('button', { name: labels.telegram.save, exact: true }).click();
  const savedResponse = await savedResponsePromise;
  expect(savedResponse.status()).toBe(200);
  const savedBody = (await savedResponse.json()) as TelegramView;
  expect(savedBody.token_source).toEqual({ kind: 'entry', name: 'docs-telegram' });
  await expect(page.getByText(labels.telegram.tokenConfigured, { exact: true })).toBeVisible();

  // The fixture runs no connection manager, so the registry is moved by hand;
  // reload once it is settled rather than racing the page's 10 s status poll.
  await setConnection('connected');
  await page.reload();
  await expect(page.getByText(labels.telegram.connected, { exact: true })).toBeVisible();
  await expect(page.getByText(labels.telegram.tokenConfigured, { exact: true })).toBeVisible();
  await expect(page.getByText('@surowan_bot', { exact: true })).toBeVisible();

  const view = (await (await page.request.get(await adminUrl('/api/telegram'))).json()) as TelegramView;
  expect(view.status.status).toBe('connected');
  expect(view.token_configured).toBe(true);
  expect(view.token_source).toEqual({ kind: 'entry', name: 'docs-telegram' });

  await captureScreenshot(page, docLocale, 'first-bot/telegram-connected');
});

test('first-bot/telegram-token-empty', async ({ page, docLocale }) => {
  const labels = docsLabels(docLocale);
  // Without a token Telegram cannot be connected; keep the page coherent.
  await setConnection('disabled');
  await page.goto(await adminUrl('/telegram'));
  await expect(page.getByText(labels.telegram.tokenConfigured, { exact: true })).toBeVisible();

  // Clearing is a draft change first; the dialog appears when the whole form is saved.
  await page.getByRole('button', { name: labels.telegram.clear, exact: true }).click();
  await expect(page.getByText(labels.telegram.removePlanned, { exact: true })).toBeVisible();
  await page.getByRole('button', { name: labels.telegram.save, exact: true }).click();
  const confirm = page.getByRole('alertdialog');
  await expect(confirm).toBeVisible();
  const clearedResponsePromise = page.waitForResponse(
    (response) => response.request().method() === 'PATCH' && new URL(response.url()).pathname === '/api/telegram',
  );
  await confirm.getByRole('button', { name: labels.telegram.clearConfirm, exact: true }).click();
  const clearedResponse = await clearedResponsePromise;
  expect(clearedResponse.status()).toBe(200);
  const clearedBody = (await clearedResponse.json()) as TelegramView;
  expect(clearedBody.token_configured).toBe(false);
  expect(clearedBody.token_source).toBeNull();
  await expect(confirm).toBeHidden();
  await expect(page.getByText(labels.telegram.tokenMissing, { exact: true })).toBeVisible();
  // The connection panel must show the reason the page is empty, not a stale status.
  await expect(page.getByText(labels.telegram.disabled, { exact: true })).toBeVisible();
  await expect(page.getByLabel(labels.telegram.tokenLabel, { exact: true })).toHaveValue('');

  const view = (await (await page.request.get(await adminUrl('/api/telegram'))).json()) as TelegramView;
  expect(view.token_configured).toBe(false);
  expect(view.token_source).toBeNull();
  expect(view.status.status).toBe('disabled');

  await captureScreenshot(page, docLocale, 'first-bot/telegram-token-empty');
});
