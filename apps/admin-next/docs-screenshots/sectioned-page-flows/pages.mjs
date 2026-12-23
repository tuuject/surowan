/**
 * The page-level flows: web search (add an engine, save, and the two failing saves), the pages that
 * keep their own buttons (Settings, Developer), and the dark tour that photographs every page.
 */
import {
  activeTitle,
  barBox,
  barText,
  expect,
  navButtons,
  navTitles,
  observe,
  open,
  pause,
  saveAndWait,
  still,
  text,
  clippedText,
} from './kit.mjs';

const { common, models, search } = text;

const _escape = (value) => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

const dialogButton = (page, name) => page.getByRole('dialog').getByRole('button', { name, exact: true });

/** Fails the search write with a status, keeping the reads real. */
async function failSearchWrite(page, status, body) {
  await page.route('**/api/search/config', async (route) => {
    if (route.request().method() === 'PUT') {
      await route.fulfill({
        status,
        contentType: 'application/json',
        body: JSON.stringify(body),
      });
    } else {
      await route.continue();
    }
  });
}

const unfailSearchWrite = (page) => page.unroute('**/api/search/config');

export const searchSettings = async (page) => {
  await open(page, '/search-settings', search.title, search.switchTitle);
  const config = await page.evaluate(async () => (await fetch('/api/search/config')).json());
  observe(
    'providers',
    config.providers.map((provider) => ({ id: provider.id, key: provider.key })),
  );
  observe('engines at open', config.engines.length);
  observe('bar at open', await barText(page));
  await still(page, 'search-settings', '0-open');

  const rows = () => page.locator('main tbody tr').filter({ hasText: 'qa-engine' });
  const before = await rows().count();

  // The editor dialog, cancelled once: nothing may be added.
  await page.getByRole('main').getByRole('button', { name: search.addEngine, exact: true }).click();
  await expect(page.getByRole('dialog')).toBeVisible();
  await still(page, 'search-settings', '1-dialog');
  await dialogButton(page, common.cancel).click();
  await pause(page, 400);
  observe('rows after cancel', { before, after: await rows().count() });

  // Then confirmed: a provider that needs no key, a made-up endpoint, a valid id.
  const provider = config.providers.find((entry) => entry.key !== 'required') ?? config.providers[0];
  await page.getByRole('main').getByRole('button', { name: search.addEngine, exact: true }).click();
  await expect(page.getByRole('dialog')).toBeVisible();
  await page.getByLabel(search.fieldId, { exact: true }).fill('qa-engine');
  await page.getByLabel(search.fieldProvider, { exact: true }).selectOption(provider.id);
  await page.getByLabel(search.fieldEndpoint, { exact: true }).fill('https://searx.example.com');
  await page.getByLabel(search.fieldNote, { exact: true }).fill('QA 用的引擎');
  if (provider.key === 'required') {
    await page.getByLabel(search.keyNew, { exact: true }).fill('qa-key-not-a-real-secret');
  }
  await still(page, 'search-settings', '2-filled');
  await dialogButton(page, common.save).click();
  await pause(page, 700);
  observe('rows after add', await rows().count());
  await still(page, 'search-settings', '3-added');

  // The switch and the URL filter, then a save that goes through.
  await page.getByRole('switch', { name: search.switchLabel }).click();
  await page.getByLabel(search.filtersLabel, { exact: true }).fill('csdn\nspam\\.example');
  const saved = await saveAndWait(page, page.getByRole('main').getByRole('button', { name: search.save, exact: true }));
  observe('save answered', `${saved.status()} ${new URL(saved.url()).pathname}`);
  await pause(page, 900);
  observe('toast after save', await page.locator('.koi-toast__root').allInnerTexts());
  observe('bar after save', await barText(page));
  await still(page, 'search-settings', '4-saved');

  // A 500 on the write: the bar must carry the failure.
  await failSearchWrite(page, 500, { error: 'internal_error', message: 'QA injected failure' });
  await page.getByLabel(search.filtersLabel, { exact: true }).fill('csdn\nother\\.example');
  await page.getByRole('main').getByRole('button', { name: search.save, exact: true }).click();
  await pause(page, 1200);
  observe('bar after 500', await barText(page));
  await still(page, 'search-settings', '5-error-500');
  unfailSearchWrite(page);

  // A 409 config_conflict: the bar must carry the conflict and a reload entry.
  await failSearchWrite(page, 409, { error: 'config_conflict', message: 'changed elsewhere' });
  await page.getByLabel(search.filtersLabel, { exact: true }).fill('csdn\nthird\\.example');
  await page.getByRole('main').getByRole('button', { name: search.save, exact: true }).click();
  await pause(page, 1200);
  const conflictBar = await barText(page);
  observe('bar after 409', conflictBar);
  observe(
    'reload entry visible',
    await page
      .getByRole('main')
      .getByRole('button', { name: common.reload, exact: true })
      .isVisible()
      .catch(() => false),
  );
  await still(page, 'search-settings', '6-conflict');
  unfailSearchWrite(page);

  // Discard loads the latest and clears the failure, when the bar offers one at all.
  const discard = page.getByRole('main').getByRole('button', { name: '放弃修改', exact: true });
  observe('discard offered', (await discard.count()) > 0);
  if ((await discard.count()) > 0) {
    await discard.click();
  } else {
    // The search bar has no discard: reloading the page is the way out of the conflict state.
    await open(page, '/search-settings', search.title, search.switchTitle);
  }
  await pause(page, 1200);
  observe('bar after discard', await barText(page));
  await still(page, 'search-settings', '7-discarded');

  // Put the fixture back: the flow added an engine, changed the switch and the filters.
  const restored = await page.evaluate(
    async (original) => {
      const current = await (await fetch('/api/search/config')).json();
      const response = await fetch('/api/search/config', {
        method: 'PUT',
        headers: { 'content-type': 'application/json', 'if-match': current.revision },
        body: JSON.stringify({ enabled: original.enabled, url_filters: original.url_filters, engines: [] }),
      });
      return response.status;
    },
    { enabled: config.enabled, url_filters: config.url_filters },
  );
  observe('search config restored', restored);
};

export const independentPages = async (page) => {
  // Settings: its own sections, its own buttons, no floating bar.
  await open(page, '/settings', text.layout.nav.settings, models.settings.adminCredentials);
  observe('settings sections', await navTitles(page));
  observe('settings has a bar', await barBox(page));
  for (let index = 0; index < (await navTitles(page)).length; index += 1) {
    await navButtons(page).nth(index).click();
    await pause(page, 400);
    observe(`settings jump ${index}`, await activeTitle(page));
  }
  await still(page, 'independent-pages', '1-settings');

  // Submitting empty credentials: both required messages.
  await page.getByRole('main').getByRole('button', { name: models.settings.updateCredentials, exact: true }).click();
  await pause(page, 500);
  observe(
    'username required shown',
    await page
      .getByText(models.settings.usernameRequired, { exact: true })
      .isVisible()
      .catch(() => false),
  );
  observe(
    'password required shown',
    await page
      .getByText(models.settings.passwordRequired, { exact: true })
      .isVisible()
      .catch(() => false),
  );
  await still(page, 'independent-pages', '2-settings-validation');

  // Developer: the independent panels and their own writes.
  await open(page, '/developer', text.layout.nav.developer, models.developer.debugTitle);
  observe('developer sections', await navTitles(page));
  observe('developer has a bar', await barBox(page));
  for (let index = 0; index < (await navTitles(page)).length; index += 1) {
    await navButtons(page).nth(index).click();
    await pause(page, 400);
    observe(`developer jump ${index}`, await activeTitle(page));
  }
  await still(page, 'independent-pages', '3-developer');

  // The debug switch writes on its own, then goes back.
  const record = page.getByRole('switch', { name: models.developer.recordLabel });
  const was = await record.isChecked();
  const [write] = await Promise.all([
    page.waitForResponse(
      (candidate) => candidate.request().method() !== 'GET' && new URL(candidate.url()).pathname.includes('/developer'),
      { timeout: 15_000 },
    ),
    record.click(),
  ]);
  await pause(page, 800);
  observe('record switch write', `${write.status()} ${new URL(write.url()).pathname}`);
  observe('record switch after', await record.isChecked());
  if ((await record.isChecked()) !== was) {
    await record.click();
    await pause(page, 800);
  }
  observe('record switch restored', await record.isChecked());

  // The models.dev source: save an address, then reset it.
  const url = page.getByLabel(models.developer.modelsDevLabel, { exact: true });
  const original = await url.inputValue();
  await url.fill('https://models.dev.example/qa.json');
  await saveAndWait(page, page.getByRole('main').getByRole('button', { name: common.save, exact: true }));
  await pause(page, 700);
  observe('models.dev value after save', await url.inputValue());
  await page.getByRole('main').getByRole('button', { name: models.developer.modelsDevReset, exact: true }).click();
  await pause(page, 900);
  observe('models.dev value after reset', await url.inputValue());
  if (original.length > 0) {
    await url.fill(original);
    if (!(await page.getByRole('main').getByRole('button', { name: common.save, exact: true }).isDisabled())) {
      await saveAndWait(page, page.getByRole('main').getByRole('button', { name: common.save, exact: true }));
    }
  }
  await still(page, 'independent-pages', '4-developer-writes');
};

const TOUR = [
  { path: '/harness', title: (t) => t.layout.nav.harness, ready: (t) => t.harness.groups.budget.title },
  { path: '/telegram', title: (t) => t.pages.telegram.title, ready: (t) => t.pages.telegram.bucketTitle },
  { path: '/discord', title: (t) => t.pages.discord.title, ready: (t) => t.pages.telegram.botMessagesTitle },
  { path: '/decision-gate', title: (t) => t.layout.nav.decisionGate, ready: (t) => t.decisionGate.behaviourTitle },
  { path: '/image-settings', title: (t) => t.image.settings.title, ready: (t) => t.image.settings.enablePanelTitle },
  { path: '/search-settings', title: (t) => t.search.title, ready: (t) => t.search.switchTitle },
  { path: '/settings', title: (t) => t.layout.nav.settings, ready: (t) => t.models.settings.adminCredentials },
  { path: '/developer', title: (t) => t.layout.nav.developer, ready: (t) => t.models.developer.debugTitle },
  { path: '/preferences', title: (t) => t.layout.nav.preferences, ready: (t) => t.pages.preferences.displayTitle },
];

export const darkTour = async (page) => {
  for (const entry of TOUR) {
    await open(page, entry.path, entry.title(text), entry.ready(text));
    const chrome = await page.evaluate(() => {
      const active = document.querySelector('main nav button[aria-current="location"]');
      const bars = [...document.querySelectorAll('main *')].filter((element) => {
        const style = getComputedStyle(element);
        return style.position === 'sticky' && style.bottom !== 'auto';
      });
      const bar = bars.at(-1);
      return {
        activeColor: active === null ? null : getComputedStyle(active).color,
        activeBackground: active === null ? null : getComputedStyle(active).backgroundColor,
        barBackground: bar === undefined ? null : getComputedStyle(bar).backgroundColor,
      };
    });
    observe(`${entry.path} chrome colors`, chrome);
    observe(
      `${entry.path} sections`,
      (await navTitles(page)).map((value) => value.replace(/，.*$/, '')),
    );
    observe(`${entry.path} clipped text`, await clippedText(page));
    await still(page, 'dark-tour', `${entry.path.slice(1)}`);
    await still(page, 'dark-tour', `${entry.path.slice(1)}-full`, { fullPage: true });
  }
};

export const flows = {
  'search-settings': searchSettings,
  'independent-pages': independentPages,
  'dark-tour': darkTour,
};
