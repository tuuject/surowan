/**
 * Scenes and flows of the question every settings page with a save bar asks
 * before unsaved edits are dropped. The Chat options page has its own in
 * `ui-capture-chat-options.mjs`. `/discord` needs `E2E_DISCORD=1`.
 *
 * The scenes and the two `settings-leave-tour-*` flows write nothing. The
 * `settings-leave-save-*` flows save one harness value and put it back.
 */
import { expect } from '@playwright/test';

const question = (page) => page.getByRole('alertdialog', { name: /离开这个页面|Leave this page/i });
const keepEditing = (page) => question(page).getByRole('button', { name: /继续编辑|Keep editing/i });
const discard = (page) => question(page).getByRole('button', { name: /放弃修改并离开|Discard and leave/i });
const hold = (page) => page.waitForTimeout(900);
const number = (page) => page.locator('main input[inputmode="numeric"]').first();
const fill = (find, value) => async (page) => {
  await find(page).fill(value);
  await expect(find(page)).toHaveValue(value);
};

/** One edit per page; each leaves the save bar with something to save. */
const PAGES = [
  { id: 'telegram', edit: fill(number, '16') },
  { id: 'discord', edit: fill(number, '16') },
  { id: 'harness', edit: fill(number, '300001') },
  {
    id: 'models',
    edit: async (page) => {
      const level = page.locator('main select').first();
      const options = await level.locator('option').evaluateAll((all) => all.map((option) => option.value));
      const current = await level.inputValue();
      await level.selectOption(options.find((value) => value !== '' && value !== current));
    },
  },
  { id: 'decision-gate', edit: fill(number, '11') },
  { id: 'search-settings', edit: fill((page) => page.locator('main textarea').first(), 'block example.com') },
  { id: 'image-settings', edit: (page) => page.locator('main [role="checkbox"]').first().click() },
];

async function openPage(page, id) {
  // The fixture runs no image service; the settings page only reads its status.
  await page.route('**/api/image/status', (route) => route.fulfill({ json: { enabled: false, models: [] } }));
  await page.goto(`/${id}`);
  await page.locator('main fieldset, main [role="checkbox"], main textarea').first().waitFor();
}

/**
 * Follows a link to another page from the sidebar, or from the drawer on a
 * phone. Their groups fold, so it takes the first one that is open.
 */
async function goElsewhere(page, id) {
  const drawer = page.getByRole('button', { name: /打开导航|Open navigation/i });
  const phone = await drawer.isVisible();
  if (phone) {
    await drawer.click();
  }
  const menu = phone ? page.getByRole('dialog') : page.locator('nav');
  await menu.locator(`a[href^="/"]:not([href="/${id}"]):visible`).first().click();
}

const expectElsewhere = async (page, id) => {
  await page.waitForURL((url) => url.pathname !== `/${id}`);
  await expect(question(page)).toBeHidden();
};

export const SETTINGS_LEAVE_SCENES = PAGES.map(({ id, edit }) => ({
  id: `settings-leave-${id}`,
  afterOnly: true,
  async run(page) {
    await openPage(page, id);
    await edit(page);
    await goElsewhere(page, id);
    await expect(question(page)).toBeVisible();
  },
}));

async function tour(page) {
  for (const { id, edit } of PAGES) {
    await openPage(page, id);
    await edit(page);
    await hold(page);
    await goElsewhere(page, id);
    await expect(question(page)).toBeVisible();
    await hold(page);
    await keepEditing(page).click();
    await expect(question(page)).toBeHidden();
    await expect(page).toHaveURL(new RegExp(`/${id}$`));
    await goElsewhere(page, id);
    await discard(page).click();
    await expectElsewhere(page, id);
    await hold(page);
  }
}

async function saveThenLeave(page) {
  await openPage(page, 'harness');
  const before = await number(page).inputValue();
  for (const value of ['300001', before]) {
    await number(page).fill(value);
    await hold(page);
    await page.locator('main button[type="submit"]').last().click();
    await expect(page.locator('main button[type="submit"]').last()).toBeDisabled();
    await expect(number(page)).toHaveValue(value);
    await hold(page);
    await goElsewhere(page, 'harness');
    await expectElsewhere(page, 'harness');
    await hold(page);
    await openPage(page, 'harness');
  }
}

const MOBILE = { id: 'mobile', width: 390, height: 844 };

export const SETTINGS_LEAVE_FLOWS = [
  { id: 'settings-leave-tour-desktop', run: tour },
  { id: 'settings-leave-tour-mobile', viewport: MOBILE, run: tour },
  { id: 'settings-leave-save-desktop', run: saveThenLeave },
  { id: 'settings-leave-save-mobile', viewport: MOBILE, run: saveThenLeave },
];
