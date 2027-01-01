import { expect, type Locator, type Page } from '@playwright/test';
import { adminUrl, test } from './helpers.ts';

/**
 * Leaving the Chat options page with unsaved edits asks first, and the
 * notification of a save stays clear of the save bar. Structural selectors only.
 */
test.use({ signedIn: true });

const CHAT = '123456789';
const OPTIONS = /\/chats\/123456789/;
const LIST = /\/chats(\?[^/]*)?$/;

const question = (page: Page): Locator => page.getByRole('alertdialog');
/** The dialog's buttons in order: keep editing, then discard and leave. */
const stay = (page: Page): Locator => question(page).getByRole('button').first();
const leave = (page: Page): Locator => question(page).getByRole('button').last();
const language = (page: Page): Locator => page.locator('#chat-language');
const submit = (page: Page): Locator => page.locator('button[type="submit"]');

/** Opens the page from the list, so the browser's Back has somewhere inside the panel to go. */
async function openOptions(page: Page): Promise<void> {
  await page.goto(await adminUrl('/chats'));
  await page.locator(`a[data-testid="chat-edit"][href*="${CHAT}"]:visible`).first().click();
  await expect(language(page)).toBeEnabled();
}

/** Answers a save without writing it, once `released` resolves. */
async function stubSave(page: Page, released: Promise<void> = Promise.resolve()): Promise<void> {
  await page.route('**/api/chats/*', async (route) => {
    if (route.request().method() !== 'PATCH') {
      await route.fallback();
      return;
    }
    await released;
    const list = await (await page.request.get(await adminUrl('/api/chats'))).json();
    await route.fulfill({ json: { ...list, apply: { applied: ['chat'], restart_required: [] } } });
  });
}

test('a page without edits is left without a question', async ({ page }) => {
  await openOptions(page);
  await language(page).selectOption('en-US');
  await language(page).selectOption({ index: 0 });
  await expect(submit(page)).toBeDisabled();
  await page.locator('main a[href^="/chats"]').first().click();
  await expect(page).toHaveURL(LIST);
  await expect(question(page)).toHaveCount(0);
});

test('a link and the browser Back ask before unsaved edits are dropped', async ({ page }) => {
  await openOptions(page);
  await language(page).selectOption('en-US');

  await page.locator('main a[href^="/chats"]').first().click();
  await stay(page).click();
  await expect(question(page)).toHaveCount(0);
  await expect(page).toHaveURL(OPTIONS);
  await expect(language(page)).toHaveValue('en-US');

  await page.evaluate(() => window.history.back());
  await expect(question(page)).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(question(page)).toHaveCount(0);
  await expect(page).toHaveURL(OPTIONS);
  await expect(language(page)).toHaveValue('en-US');

  await page.evaluate(() => window.history.back());
  await leave(page).click();
  await expect(page).toHaveURL(LIST);
  await expect(question(page)).toHaveCount(0);
});

test('coming back with Forward closes the question, and the next Back asks again', async ({ page }) => {
  await openOptions(page);
  await language(page).selectOption('en-US');
  for (let round = 0; round < 2; round += 1) {
    await page.evaluate(() => window.history.back());
    await expect(question(page)).toBeVisible();
    await page.evaluate(() => window.history.forward());
    await expect(question(page)).toHaveCount(0);
    await expect(page).toHaveURL(OPTIONS);
    await expect(language(page)).toHaveValue('en-US');
  }

  // The history is still in step: staying puts the address back, and leaving goes to the list.
  await page.evaluate(() => window.history.back());
  await expect(question(page)).toBeVisible();
  await stay(page).click();
  await expect(page).toHaveURL(OPTIONS);
  await page.evaluate(() => window.history.back());
  await leave(page).click();
  await expect(page).toHaveURL(LIST);
});

test('a reload asks through the browser, and only while something is unsaved', async ({ page }) => {
  await stubSave(page);
  await openOptions(page);
  const prompts: string[] = [];
  page.on('dialog', async (dialog) => {
    prompts.push(dialog.type());
    await dialog.dismiss();
  });
  await language(page).selectOption('en-US');
  await page.evaluate(() => window.location.reload());
  await expect.poll(() => prompts).toEqual(['beforeunload']);
  await expect(language(page)).toHaveValue('en-US');

  await submit(page).click();
  await expect(submit(page)).toBeDisabled();
  await expect(language(page)).toBeEnabled();
  await page.reload();
  await expect(language(page)).toBeEnabled();
  expect(prompts).toHaveLength(1);
});

test('a save that lands while the question is open lets the navigation go on', async ({ page }) => {
  let release = (): void => undefined;
  await stubSave(page, new Promise<void>((resolve) => (release = resolve)));
  await openOptions(page);
  await language(page).selectOption('en-US');
  await submit(page).click();
  await page.locator('main a[href^="/chats"]').first().click();
  await expect(question(page)).toBeVisible();
  release();
  await expect(page).toHaveURL(LIST);
  await expect(question(page)).toHaveCount(0);
});

test('signing out is not held by unsaved edits', async ({ page }) => {
  // The panel signs out locally even when the request fails; the shared session stays valid for the next test.
  await page.route('**/api/auth/logout', (route) => route.fulfill({ status: 500, json: {} }));
  await openOptions(page);
  await language(page).selectOption('en-US');
  await page.locator('header button[aria-haspopup="menu"]').last().click();
  await page.getByRole('menuitem').last().click();
  await expect(page.getByTestId('auth-switch-to-code')).toBeVisible();
  await expect(page).toHaveURL(await adminUrl('/'));
});

for (const width of [1440, 390]) {
  test(`the notification of a save leaves the save bar visible at ${width}px`, async ({ page }) => {
    await page.setViewportSize({ width, height: 844 });
    await stubSave(page);
    await openOptions(page);
    await language(page).selectOption('en-US');
    await submit(page).click();
    const toast = page.locator('[data-koi-toast]').last();
    await expect(toast).toBeVisible();
    const box = async (locator: Locator) => {
      const found = await locator.boundingBox();
      expect(found).not.toBeNull();
      return found as NonNullable<typeof found>;
    };
    const [note, status, button] = [
      await box(toast),
      await box(page.locator('#chat-options-status')),
      await box(submit(page)),
    ];
    expect(note.y + note.height).toBeLessThanOrEqual(Math.min(status.y, button.y));
  });
}
