import { expect, type Locator, type Page, type Route } from '@playwright/test';
import { adminUrl, test } from './helpers.ts';

/**
 * The prompts page asks before an unsaved prompt is dropped. The selected prompt
 * is part of the address, so choosing another one counts as leaving, while
 * filtering the list does not. Structural selectors only.
 */
test.use({ signedIn: true });

const DRAFT = 'An unsaved prompt.';

const question = (page: Page): Locator => page.getByRole('alertdialog');
/** The dialog's buttons in order: keep the page as it is, then go on. */
const stay = (page: Page): Locator => question(page).getByRole('button').first();
const leave = (page: Page): Locator => question(page).getByRole('button').last();
const editor = (page: Page): Locator => page.locator('#prompt-text');
/** What the editor holds. It is no form field, so its value is its text; this is the test's own data, not copy. */
const prompt = (page: Page): Promise<string> => editor(page).innerText();
/** The save button is the first one after the note. */
const save = (page: Page): Locator => page.locator('#prompt-note').locator('xpath=following::button[1]');
/** The rail's rows: the global prompt, then one per Chat. */
const scope = (page: Page, index: number): Locator => page.locator('main aside button[aria-pressed]').nth(index);
const filter = (page: Page): Locator => page.locator('main aside form input');
const home = (page: Page): Locator => page.locator('a[href="/"]:visible').first();
const back = (page: Page): Promise<void> => page.evaluate(() => window.history.back());

async function expectSelected(page: Page, index: number): Promise<void> {
  await expect(scope(page, index)).toHaveAttribute('aria-pressed', 'true');
  await expect(editor(page)).toBeVisible();
}

async function expectPrompt(page: Page, text: string): Promise<void> {
  await expect.poll(() => prompt(page)).toBe(text);
}

/** Opens the global prompt and then the first Chat's, so Back leads from one prompt to the other. */
async function openChatPrompt(page: Page): Promise<void> {
  await page.goto(await adminUrl('/prompts'));
  await expectSelected(page, 0);
  await scope(page, 1).click();
  await expectSelected(page, 1);
}

/** Holds the page's own write until `release`, then sends it, or answers with what `answer` makes of it. */
async function holdWrite(page: Page, answer?: (route: Route) => Promise<void>): Promise<() => void> {
  let release = (): void => undefined;
  const released = new Promise<void>((resolve) => (release = resolve));
  await page.route('**/api/prompts/**', async (route) => {
    if (route.request().method() === 'GET') {
      await route.fallback();
      return;
    }
    await released;
    await (answer === undefined ? route.continue() : answer(route));
  });
  return release;
}

test('choosing another prompt asks before the unsaved one is dropped', async ({ page }) => {
  await openChatPrompt(page);
  const before = await prompt(page);
  await editor(page).fill(DRAFT);

  await scope(page, 0).click();
  await stay(page).click();
  await expect(question(page)).toHaveCount(0);
  await expectSelected(page, 1);
  await expectPrompt(page, DRAFT);

  await scope(page, 0).click();
  await leave(page).click();
  await expectSelected(page, 0);
  await expect(question(page)).toHaveCount(0);

  // The draft is gone, and it went nowhere else.
  expect(await prompt(page)).not.toBe(DRAFT);
  await scope(page, 1).click();
  await expectSelected(page, 1);
  expect(await prompt(page)).toBe(before);
});

test('links, Back and Forward ask too, and the history stays in step', async ({ page }) => {
  await openChatPrompt(page);
  const address = page.url();
  await editor(page).fill(DRAFT);

  await home(page).click();
  await stay(page).click();
  await expect(page).toHaveURL(address);

  for (let round = 0; round < 2; round += 1) {
    await back(page);
    await expect(question(page)).toBeVisible();
    await page.evaluate(() => window.history.forward());
    await expect(question(page)).toHaveCount(0);
    await expect(page).toHaveURL(address);
    await expectSelected(page, 1);
  }
  await back(page);
  await stay(page).click();
  await expect(page).toHaveURL(address);
  await expectPrompt(page, DRAFT);

  await back(page);
  await leave(page).click();
  await expectSelected(page, 0);
  await expect(page).toHaveURL(await adminUrl('/prompts'));
  await expect(question(page)).toHaveCount(0);
});

test('filtering the list keeps the draft and asks nothing', async ({ page }) => {
  // The trailing slash is dropped by the first navigation on the page.
  for (const path of ['/prompts', '/prompts/']) {
    await page.goto(await adminUrl(path));
    await expectSelected(page, 0);
    await editor(page).fill(DRAFT);
    await filter(page).fill('no such chat');
    await filter(page).press('Enter');
    await expect(page).toHaveURL(/search=/);
    await expect(scope(page, 1)).toHaveCount(0);
    await expect(question(page)).toHaveCount(0);
    await expectPrompt(page, DRAFT);
    await back(page);
    await expect(page).not.toHaveURL(/search=/);
    await expect(question(page)).toHaveCount(0);
    await expectPrompt(page, DRAFT);
    await home(page).click();
    await leave(page).click();
    await expect(page).toHaveURL(await adminUrl('/'));
  }
});

test('an untouched prompt, an edit taken back and a note alone are left without a question', async ({ page }) => {
  await openChatPrompt(page);
  await scope(page, 0).click();
  await expectSelected(page, 0);

  await editor(page).focus();
  await page.keyboard.type('x');
  await scope(page, 1).click();
  await stay(page).click();
  await editor(page).focus();
  await page.keyboard.press('Backspace');
  // A note is stored with a version, and an unchanged prompt makes none.
  await page.locator('#prompt-note').fill('why');
  await scope(page, 1).click();
  await expectSelected(page, 1);
  await expect(question(page)).toHaveCount(0);
});

test('a reload asks through the browser', async ({ page }) => {
  await openChatPrompt(page);
  const prompts: string[] = [];
  page.on('dialog', async (dialog) => {
    prompts.push(dialog.type());
    await dialog.dismiss();
  });
  await editor(page).fill(DRAFT);
  await page.evaluate(() => window.location.reload());
  await expect.poll(() => prompts).toEqual(['beforeunload']);
  await expectPrompt(page, DRAFT);
});

test('a saved prompt is left at once, before the page has read it back', async ({ page }) => {
  await openChatPrompt(page);
  await editor(page).fill('A saved prompt.');
  // The refreshed file never arrives, so the page still holds the old one.
  await page.route('**/api/prompts/group?*', async (route) => {
    await (route.request().method() === 'GET' ? new Promise(() => undefined) : route.fallback());
  });
  await save(page).click();
  await expect(page.locator('[data-koi-toast]').last()).toBeVisible();
  await scope(page, 0).click();
  await expectSelected(page, 0);
  await expect(question(page)).toHaveCount(0);
  await page.unrouteAll({ behavior: 'ignoreErrors' });
  await page.reload();
  await scope(page, 1).click();
  await expectPrompt(page, 'A saved prompt.');
});

test('a save that lands while the question is open goes on to the other prompt', async ({ page }) => {
  await openChatPrompt(page);
  const release = await holdWrite(page);
  await editor(page).fill('Saved while asked.');
  await save(page).click();
  await scope(page, 0).click();
  await expect(question(page)).toBeVisible();
  release();
  await expectSelected(page, 0);
  await expect(question(page)).toHaveCount(0);
  expect(await prompt(page)).not.toBe('Saved while asked.');
  // The result belongs to the other prompt.
  await expect(page.locator('main [role="status"]:visible')).toHaveCount(0);
  await back(page);
  await expectSelected(page, 1);
  await expectPrompt(page, 'Saved while asked.');
});

test('nothing can be typed between a save and the refreshed prompt', async ({ page }) => {
  await openChatPrompt(page);
  const release = await holdWrite(page);
  let refresh = (): void => undefined;
  const refreshed = new Promise<void>((resolve) => (refresh = resolve));
  await editor(page).fill('Saved and locked.');
  await page.route('**/api/prompts/group?*', async (route) => {
    if (route.request().method() === 'GET') {
      await refreshed;
    }
    await route.fallback();
  });
  const locked = async (): Promise<void> => {
    await expect(editor(page)).toHaveAttribute('contenteditable', 'false');
    await expect(page.locator('#prompt-note')).toBeDisabled();
  };
  await save(page).click();
  await locked();
  release();
  await expect(page.locator('[data-koi-toast]').last()).toBeVisible();
  await locked();
  refresh();
  await expect(editor(page)).toHaveAttribute('contenteditable', 'true');
  await expectPrompt(page, 'Saved and locked.');
  await expect(page.locator('#prompt-note')).toBeEnabled();
});

test('the version history arriving late or changing leaves the draft alone', async ({ page }) => {
  let arrive = (): void => undefined;
  const arrived = new Promise<void>((resolve) => (arrive = resolve));
  await page.route('**/api/prompts/versions?*', async (route) => {
    await arrived;
    await route.fallback();
  });
  await page.goto(await adminUrl('/prompts'));
  await expectSelected(page, 0);
  await editor(page).fill(DRAFT);
  await scope(page, 1).click();
  await expect(question(page)).toBeVisible();
  const history = page.waitForResponse((response) => response.url().includes('/api/prompts/versions'));
  arrive();
  await (await history).finished();
  await expect(page.locator('main table tbody td').nth(1)).toBeVisible();
  await expect(question(page)).toBeVisible();
  await stay(page).click();
  await expectPrompt(page, DRAFT);
});

test('Windows line breaks do not count as an edit', async ({ page }) => {
  await page.route('**/api/prompts/global?*', async (route) => {
    const response = await route.fetch();
    await route.fulfill({ response, json: { ...(await response.json()), prompt: 'one\r\ntwo' } });
  });
  await page.goto(await adminUrl('/prompts'));
  await expectSelected(page, 0);
  await editor(page).focus();
  await page.keyboard.type('x');
  await scope(page, 1).click();
  await stay(page).click();
  await editor(page).focus();
  await page.keyboard.press('Backspace');
  await scope(page, 1).click();
  await expectSelected(page, 1);
  await expect(question(page)).toHaveCount(0);
});

test('a save with runs still on the old prompt stays to ask about them', async ({ page }) => {
  await openChatPrompt(page);
  const release = await holdWrite(page, async (route) => {
    const response = await route.fetch();
    await route.fulfill({ response, json: { ...(await response.json()), affected_running: 2 } });
  });
  await editor(page).fill('Saved with runs going.');
  await save(page).click();
  await scope(page, 0).click();
  await expect(question(page)).toBeVisible();
  release();
  await expect(page.locator('[data-koi-toast]').last()).toBeVisible();
  await page.unrouteAll({ behavior: 'wait' });
  // The dialog on screen is now the other one: going on with it cancels this Chat's runs and stays here.
  const cancel = page.waitForRequest((request) => request.method() === 'POST');
  await leave(page).click();
  expect(new URL((await cancel).url()).pathname).toBe('/api/prompts/cancel-running');
  expect((await cancel).postDataJSON()).toMatchObject({ scope: 'group' });
  await expect(question(page)).toHaveCount(0);
  await expectSelected(page, 1);
  await expectPrompt(page, 'Saved with runs going.');
});

test('a refused save stays on the prompt and says so', async ({ page }) => {
  await openChatPrompt(page);
  const release = await holdWrite(page, (route) =>
    route.fulfill({ status: 500, json: { error: 'internal', message: 'stub' } }),
  );
  await editor(page).fill(DRAFT);
  await save(page).click();
  await scope(page, 0).click();
  await expect(question(page)).toBeVisible();
  release();
  await expect(page.locator('main [role="alert"]')).toHaveCount(1);
  await stay(page).click();
  await expectSelected(page, 1);
  await expectPrompt(page, DRAFT);
});

test('a conflict while the question is open stays on the prompt', async ({ page }) => {
  await openChatPrompt(page);
  const release = await holdWrite(page);
  await editor(page).fill(DRAFT);
  await save(page).click();
  await scope(page, 0).click();
  await expect(question(page)).toBeVisible();

  const chat = new URL(page.url()).searchParams.get('chat') ?? '';
  const url = await adminUrl(`/api/prompts/group?chat=${encodeURIComponent(chat)}`);
  const { content_hash } = await (await page.request.get(`${url}&source=file`)).json();
  const written = await page.request.put(url, {
    headers: { 'if-match': `"${content_hash}"`, 'idempotency-key': crypto.randomUUID() },
    data: { prompt: 'Saved by someone else.' },
  });
  expect(written.ok()).toBe(true);

  release();
  await expect(question(page)).toHaveCount(0);
  await expectSelected(page, 1);
  await expectPrompt(page, 'Saved by someone else.');
  await expect(page.locator('main [role="alert"]')).toHaveCount(1);
});

test('a write that answers after its prompt was left does not speak for the next one', async ({ page }) => {
  await openChatPrompt(page);
  const release = await holdWrite(page, async (route) => {
    const response = await route.fetch();
    await route.fulfill({ response, json: { ...(await response.json()), affected_running: 2 } });
  });
  await editor(page).fill('Saved after leaving.');
  await save(page).click();
  await scope(page, 0).click();
  await leave(page).click();
  await expectSelected(page, 0);
  release();
  await expect(page.locator('[data-koi-toast]').last()).toBeVisible();
  await expect(question(page)).toHaveCount(0);
  await expect(page.locator('main [role="status"]:visible')).toHaveCount(0);
});

test('restoring a version mentions the unsaved draft only when there is one', async ({ page }) => {
  await openChatPrompt(page);
  const restore = page.locator('main table button:visible').first();
  await restore.click();
  await expect(question(page).locator('br')).toHaveCount(0);
  await stay(page).click();
  await expect(question(page)).toHaveCount(0);

  await editor(page).fill(DRAFT);
  await restore.click();
  await expect(question(page).locator('br')).toHaveCount(1);
  await leave(page).click();
  await expect(question(page)).toHaveCount(0);
  expect(await prompt(page)).not.toBe(DRAFT);
  await scope(page, 0).click();
  await expectSelected(page, 0);
});
