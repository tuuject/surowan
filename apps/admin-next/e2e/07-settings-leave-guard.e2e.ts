import { expect, type Locator, type Page, type Route } from '@playwright/test';
import { adminUrl, test } from './helpers.ts';

/**
 * Every settings page with a save bar asks before unsaved edits are dropped, and
 * stops asking once nothing is unsaved. How the question itself behaves (Back,
 * Forward, reload, sign-out) is covered on the Chat options page, `06`.
 * Structural selectors only.
 */
test.use({ signedIn: true });

const question = (page: Page): Locator => page.getByRole('alertdialog');
/** The dialog's buttons in order: keep editing, then discard and leave. */
const stay = (page: Page): Locator => question(page).getByRole('button').first();
const leave = (page: Page): Locator => question(page).getByRole('button').last();
/** The save bar is the last thing on every settings page, and saving is its last button. */
const save = (page: Page): Locator => page.locator('main button').last();
const home = (page: Page): Locator => page.locator('a[href="/"]:visible').first();

interface SettingsPage {
  readonly path: string;
  /** One control that is there as soon as the form is. */
  readonly control: (page: Page) => Locator;
  /** The value the edit gives it; a checkbox is toggled instead. */
  readonly value: string | null;
}

const number = (page: Page): Locator => page.locator('main input[inputmode="numeric"]').first();

const PAGES: readonly SettingsPage[] = [
  { path: '/telegram', control: number, value: '16' },
  { path: '/discord', control: number, value: '16' },
  { path: '/harness', control: number, value: '300001' },
  { path: '/models', control: (page) => page.locator('main select').first(), value: 'high' },
  { path: '/decision-gate', control: number, value: '11' },
  { path: '/search-settings', control: (page) => page.locator('main textarea').first(), value: 'block example.com' },
  { path: '/image-settings', control: (page) => page.locator('main [role="checkbox"]').first(), value: null },
];

async function read(control: Locator): Promise<string | boolean> {
  return control.evaluate((element: HTMLInputElement) => {
    const checked = element.getAttribute('aria-checked');
    return checked === null ? element.value : checked === 'true';
  });
}

async function write(control: Locator, value: string | boolean): Promise<void> {
  if (typeof value === 'boolean') {
    await control.click();
    expect(await read(control)).toBe(value);
  } else if ((await control.evaluate((element) => element.tagName)) === 'SELECT') {
    await control.selectOption(value);
  } else {
    await control.fill(value);
  }
}

async function open(page: Page, path: string, control: Locator): Promise<void> {
  // The shared fixture runs no image service; the settings page only reads its status.
  await page.route('**/api/image/status', (route) => route.fulfill({ json: { enabled: false, models: [] } }));
  await page.goto(await adminUrl(path));
  await expect(control).toBeEnabled();
}

async function expectHome(page: Page): Promise<void> {
  await expect(page).toHaveURL(await adminUrl('/'));
  await expect(question(page)).toHaveCount(0);
}

for (const { path, control: find, value } of PAGES) {
  test(`${path} asks only while something is unsaved`, async ({ page }) => {
    const control = find(page);
    await open(page, path, control);
    const before = await read(control);
    const after = value ?? !before;
    expect(after).not.toEqual(before);

    await write(control, after);
    await home(page).click();
    await stay(page).click();
    await expect(question(page)).toHaveCount(0);
    await expect(page).toHaveURL(await adminUrl(path));
    expect(await read(control)).toEqual(after);

    await home(page).click();
    await leave(page).click();
    await expectHome(page);

    // Nothing was written, and an edit that is taken back is no edit.
    await open(page, path, control);
    expect(await read(control)).toEqual(before);
    await write(control, after);
    await write(control, before);
    await home(page).click();
    await expectHome(page);
  });
}

test('an input that does not parse yet is asked about too', async ({ page }) => {
  for (const path of ['/telegram', '/harness', '/decision-gate']) {
    await open(page, path, number(page));
    await number(page).fill('1.5');
    await expect(save(page)).toBeDisabled();
    await home(page).click();
    await leave(page).click();
    await expectHome(page);
  }
});

test('a page opened with a trailing slash asks too', async ({ page }) => {
  await open(page, '/harness/', number(page));
  await number(page).fill('300001');
  await home(page).click();
  await expect(question(page)).toBeVisible();
});

test('Back right after leaving is not asked about again', async ({ page }) => {
  await open(page, '/harness', number(page));
  await number(page).fill('300001');
  // The next page cannot load yet, so the left one is still on screen.
  let release = (): void => undefined;
  const released = new Promise<void>((resolve) => (release = resolve));
  await page.route('**/*.js', async (route) => {
    await released;
    await route.fallback();
  });
  await home(page).click();
  await leave(page).click();
  await expectHome(page);
  await expect(number(page)).toBeVisible();
  await page.evaluate(() => window.history.back());
  await expect(page).toHaveURL(await adminUrl('/harness'));
  release();
  await expect(question(page)).toHaveCount(0);
  await expect(number(page)).toBeEnabled();
  await expect(page).toHaveURL(await adminUrl('/harness'));
});

test('a saved page is left without a question', async ({ page }) => {
  for (const { path, control: find, value } of PAGES.filter((entry) => entry.value !== null)) {
    const control = find(page);
    await open(page, path, control);
    await write(control, value ?? '');
    const answered = page.waitForResponse((response) => !['GET', 'HEAD'].includes(response.request().method()));
    await save(page).click();
    expect((await answered).ok(), path).toBe(true);
    await expect(page.locator('[data-koi-toast]').last()).toBeVisible();
    await expect(control).toBeEnabled();
    await home(page).click();
    await expectHome(page);
  }
});

/** Holds the page's own write until `release`, then sends it, or answers with what `answer` makes of it. */
async function holdWrite(page: Page, answer?: (route: Route) => Promise<void>): Promise<() => void> {
  let release = (): void => undefined;
  const released = new Promise<void>((resolve) => (release = resolve));
  await page.route('**/api/**', async (route) => {
    if (route.request().method() === 'GET') {
      await route.fallback();
      return;
    }
    await released;
    await (answer === undefined ? route.continue() : answer(route));
  });
  return release;
}

/** Moves the configuration's revision like a second administrator would. */
async function saveElsewhere(page: Page): Promise<void> {
  const url = await adminUrl('/api/harness');
  const { revision, saved } = await (await page.request.get(url)).json();
  const written = await page.request.put(url, {
    headers: { 'if-match': `"${revision}"`, 'idempotency-key': crypto.randomUUID() },
    data: { values: { max_concurrency: saved.max_concurrency + 1 } },
  });
  expect(written.ok()).toBe(true);
}

// Values no other test saves, so every one of these is an edit.
const PENDING: Record<string, string> = {
  '/telegram': '18',
  '/discord': '18',
  '/harness': '300018',
  '/models': 'medium',
  '/decision-gate': '18',
  '/search-settings': 'block pending.example.com',
};

for (const { path, control: find } of PAGES.filter((entry) => PENDING[entry.path] !== undefined)) {
  const value = PENDING[path] as string;

  test(`${path}: a save refused while the question is open does not leave the page`, async ({ page }) => {
    const control = find(page);
    await open(page, path, control);
    const release = await holdWrite(page);
    await write(control, value);
    await save(page).click();
    await home(page).click();
    await expect(question(page)).toBeVisible();
    await saveElsewhere(page);
    const refused = page.waitForResponse((response) => response.request().method() !== 'GET');
    release();
    expect((await refused).status()).toBe(409);
    await expect(page.locator('main [role="alert"]').first()).toBeVisible();
    if (path === '/harness') {
      // This form restarts from the file after a conflict, so there is nothing left to ask about.
      await expect(question(page)).toHaveCount(0);
    } else {
      await stay(page).click();
      expect(await read(control)).toBe(value);
    }
    await expect(page).toHaveURL(await adminUrl(path));
  });

  test(`${path}: a save that lands while the question is open lets the navigation go on`, async ({ page }) => {
    const control = find(page);
    await open(page, path, control);
    const release = await holdWrite(page);
    await write(control, value);
    await save(page).click();
    await home(page).click();
    await expect(question(page)).toBeVisible();
    release();
    await expectHome(page);
    // The history is in step with the page: Back returns to the saved form.
    await page.evaluate(() => window.history.back());
    await expect(page).toHaveURL(await adminUrl(path));
    await expect(control).toBeEnabled();
    expect(await read(control)).toBe(value);
  });
}

test('a save that was written but not applied stays on the page to say so', async ({ page }) => {
  for (const path of ['/telegram', '/harness', '/decision-gate']) {
    const control = number(page);
    await open(page, path, control);
    // Leaves a page of the panel ahead in the history.
    await home(page).click();
    await expectHome(page);
    await page.evaluate(() => window.history.back());
    await expect(control).toBeEnabled();
    const release = await holdWrite(page, async (route) => {
      await route.fetch();
      await route.fulfill({ status: 500, json: { error: 'apply_failed', message: 'stub', file_written: true } });
    });
    await control.fill(path === '/harness' ? '300019' : '19');
    await save(page).click();
    await expect(save(page)).toBeDisabled();
    // The browser changes the address before the question is answered, so staying has to put it back.
    await page.evaluate(() => window.history.forward());
    await expect(question(page)).toBeVisible();
    release();
    await expect(question(page)).toHaveCount(0);
    await expect(page).toHaveURL(await adminUrl(path));
    await expect(page.locator('main [role="alert"]').first()).toBeVisible();
    await expect(control).toHaveValue(path === '/harness' ? '300019' : '19');
    await page.unrouteAll({ behavior: 'ignoreErrors' });
  }
});

test.describe('a save that keeps the revision, and so the form, stops the question', () => {
  test('search settings: a new key for a stored engine', async ({ page }) => {
    const engine = {
      id: 'main',
      enabled: true,
      endpoint: 'https://search.example.com',
      results: 5,
      timeout_seconds: 15,
      note: '',
      key_configured: true,
    };
    await page.route('**/api/search/config', async (route) => {
      const config = await (await page.request.get(await adminUrl('/api/search/config'))).json();
      const provider = config.providers.find((entry: { key: string }) => entry.key === 'required').id;
      await route.fulfill({ json: { ...config, engines: [{ ...engine, provider }] } });
    });
    await open(page, '/search-settings', page.locator('main textarea').first());
    await page.locator('main tbody tr:visible button').first().click();
    const editor = page.getByRole('dialog');
    await editor.locator('select[id$="-key-mode"]').selectOption('new');
    await editor.locator('input[id$="-key"]').fill('rotated-key');
    // The close cross comes after the footer's cancel and save.
    await editor.getByRole('button').nth(-2).click();
    await expect(editor).toHaveCount(0);
    await expectAskedUntilSaved(page);
  });

  test('image settings: the keychain entry already in use', async ({ page }) => {
    const { entries } = await (await page.request.get(await adminUrl('/api/keychain'))).json();
    const source = { kind: 'entry', name: entries[0].name };
    await page.route('**/api/image/config', async (route) => {
      await route.fulfill({
        json:
          route.request().method() === 'GET'
            ? {
                revision: 'same',
                enabled: true,
                credentials: ['openrouter'],
                credential_key_sources: { openrouter: source },
                models: [IMAGE_MODEL],
              }
            : { enabled: true, apply: { applied: ['image'], restart_required: [] } },
      });
    });
    await page.route('**/api/image/models', (route) => route.fulfill({ json: { models: [] } }));
    const mode = page.locator('main select[id$="-source"]').first();
    await open(page, '/image-settings', mode);
    await mode.selectOption('entry');
    await expectAskedUntilSaved(page);
  });
});

async function expectAskedUntilSaved(page: Page): Promise<void> {
  await home(page).click();
  await stay(page).click();
  await expect(question(page)).toHaveCount(0);
  await save(page).click();
  await expect(page.locator('[data-koi-toast]').last()).toBeVisible();
  await expect(save(page)).toBeEnabled();
  await home(page).click();
  await expectHome(page);
}

const IMAGE_MODEL = {
  id: 'example/model@a',
  name: 'Example',
  provider: 'openrouter',
  credentialRef: 'openrouter',
  upstreamModel: 'example/model',
  providerTag: 'a',
  capabilities: { imageInput: false, maxInputImages: 0, maxOutputs: 1, aspectRatios: ['1:1'], resolutionClasses: [] },
};
