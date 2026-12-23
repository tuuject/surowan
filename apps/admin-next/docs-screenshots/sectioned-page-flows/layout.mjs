/**
 * The layout flows: keyboard clearance against the sticky dropdown and the floating bar on a short
 * viewport, the stacked section dropdown on a phone, and a section that unmounts under a jump
 * (image settings' models panel turning off).
 */
import {
  activeTitle,
  barBox,
  barText,
  dropdownBox,
  expect,
  headingBoxes,
  horizontalOverflow,
  navButtons,
  navTitles,
  observe,
  open,
  pause,
  saveAndWait,
  takeWrites,
  setViewport,
  still,
  tabStep,
  text,
} from './kit.mjs';

const { harness, image } = text;

const escapeRegExp = (value) => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const COMBOBOX = (page) => page.locator('main').locator('button[role="combobox"]').first();

async function chooseSection(page, title) {
  await COMBOBOX(page).click();
  const listbox = page.getByRole('listbox');
  await expect(listbox).toBeVisible();
  observe('dropdown options', await listbox.getByRole('option').allInnerTexts());
  await listbox.getByRole('option', { name: new RegExp(escapeRegExp(title)) }).click();
  await pause(page, 700);
}

/** The stacked dropdown's value and its options, opened and closed again. */
async function menuState(page) {
  const value = (await COMBOBOX(page).innerText()).trim();
  await COMBOBOX(page).click();
  const listbox = page.getByRole('listbox');
  await expect(listbox).toBeVisible();
  const options = (await listbox.getByRole('option').allInnerTexts()).map((entry) => entry.replace(/，.*$/, ''));
  await page.keyboard.press('Escape');
  await pause(page, 300);
  return { value, options, legal: options.some((option) => value.includes(option)) };
}

export const tabClearance = async (page) => {
  for (const [label, width, height] of [
    ['short-wide', 1440, 640],
    ['short-phone', 390, 640],
  ]) {
    await setViewport(page, width, height, label);
    await open(page, '/telegram', text.pages.telegram.title, text.pages.telegram.bucketTitle);
    const bar = await barBox(page);
    const menu = await dropdownBox(page);
    observe(`${label} chrome`, { bar, menu });
    const hits = [];
    for (let step = 0; step < 45; step += 1) {
      const audit = await tabStep(page);
      if (audit === null) {
        continue;
      }
      if (audit.under.length > 0 || audit.offscreen) {
        hits.push(audit);
      }
    }
    observe(`${label} focused controls hidden by the chrome`, hits);
    await still(page, 'tab-clearance', `${label}-end`);
  }
};

export const edgeCases = async (page) => {
  await open(page, '/harness', text.layout.nav.harness, harness.groups.budget.title);
  const field = page.getByLabel(harness.fields.max_concurrency.label, { exact: true });
  const save = page.getByRole('main').getByRole('button', { name: harness.save, exact: true });

  // The same entry clicked twice in a row: no double jump, no error.
  await navButtons(page).nth(2).click();
  await navButtons(page).nth(2).click();
  await pause(page, 700);
  observe('after double nav click', await activeTitle(page));

  // A very long value: the field flags it, the page stays usable.
  await field.fill('9'.repeat(200));
  await pause(page, 600);
  observe('after long input', {
    routeError: (await page.locator('[data-route-error]').count()) > 0,
    status: (await barText(page))?.status ?? null,
    saveDisabled: await save.isDisabled(),
  });
  await still(page, 'edge-cases', '1-long-input');
  await field.fill(await field.inputValue().then((value) => value.slice(0, 1)));
  await pause(page, 300);

  // A double click on Save: the button disables itself, so one write is expected.
  takeWrites();
  await field.fill('7');
  await expect(save).toBeEnabled();
  await save.click();
  await save.click({ timeout: 2000 }).catch(() => undefined);
  await pause(page, 1200);
  observe('writes after double save', takeWrites());
  await still(page, 'edge-cases', '2-double-save');

  // Back to another page and forward again: the skeleton re-attaches without an error.
  await page.goto('/preferences');
  await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
  await page.goBack();
  await expect(page.getByRole('heading', { name: harness.groups.budget.title, exact: true }).first()).toBeVisible();
  await pause(page, 600);
  observe('after back', await activeTitle(page));
  await page.goForward();
  await pause(page, 400);
  observe('after forward', await page.locator('main').getByRole('heading', { level: 1 }).innerText());
  await still(page, 'edge-cases', '3-back-forward');

  // Put the value the flow saved back.
  await page.goBack();
  await expect(page.getByRole('heading', { name: harness.groups.budget.title, exact: true }).first()).toBeVisible();
  await page.getByLabel(harness.fields.max_concurrency.label, { exact: true }).fill('4');
  if (!(await save.isDisabled())) {
    await saveAndWait(page, save);
  }
};

export const phoneMenu = async (page) => {
  await setViewport(page, 390, 844, 'phone');
  const pages = [
    {
      path: '/harness',
      title: text.layout.nav.harness,
      ready: harness.groups.budget.title,
      last: harness.groups.proactiveReply.title,
    },
    {
      path: '/decision-gate',
      title: text.layout.nav.decisionGate,
      ready: text.decisionGate.behaviourTitle,
      last: text.decisionGate.connectionTitle,
    },
    {
      path: '/telegram',
      title: text.pages.telegram.title,
      ready: text.pages.telegram.bucketTitle,
      last: text.pages.telegram.botMessagesTitle,
    },
  ];
  for (const entry of pages) {
    await open(page, entry.path, entry.title, entry.ready);
    observe(`${entry.path} overflow`, await horizontalOverflow(page));
    observe(`${entry.path} dropdown box`, await dropdownBox(page));
    observe(`${entry.path} menu`, await menuState(page));
    await still(page, 'phone-menu', `${entry.path.slice(1)}-open`);

    await chooseSection(page, entry.last);
    observe(`${entry.path} after jump`, await activeTitle(page));
    const boxes = await headingBoxes(page);
    const menu = await dropdownBox(page);
    const last = boxes.find((box) => box.title === entry.last);
    observe(`${entry.path} last heading vs dropdown`, {
      last,
      menu,
      hidden: last !== undefined && menu !== null && last.top < menu.bottom,
    });
    await still(page, 'phone-menu', `${entry.path.slice(1)}-jumped`);

    await page.evaluate(() => window.scrollTo({ top: document.body.scrollHeight, behavior: 'auto' }));
    await pause(page, 800);
    const atBottom = await headingBoxes(page);
    const bar = await barBox(page);
    const lastAtBottom = atBottom.find((box) => box.title === entry.last);
    observe(`${entry.path} at bottom`, {
      active: await activeTitle(page),
      lastHeading: lastAtBottom,
      bar,
      covered: lastAtBottom !== undefined && bar !== null && lastAtBottom.bottom > bar.top,
    });
    observe(`${entry.path} overflow at bottom`, await horizontalOverflow(page));
    await still(page, 'phone-menu', `${entry.path.slice(1)}-bottom`);
  }
};

export const imageSettingsUnmount = async (page) => {
  await open(page, '/image-settings', image.settings.title, image.settings.enablePanelTitle);
  const modelsTitle = image.settings.modelsPanelTitle;
  observe('sections with image generation on', await navTitles(page));
  await still(page, 'image-settings-unmount', '0-open');

  // Jump to the models panel without scrolling, then turn generation off: the section unmounts.
  await navButtons(page).nth(1).click();
  await pause(page, 600);
  observe('active after jump', await activeTitle(page));
  const enable = page.getByRole('checkbox', { name: image.settings.enableLabel });
  observe('enable checkbox found', (await enable.count()) === 1);
  await enable.uncheck();
  await pause(page, 800);
  observe('sections with image generation off', await navTitles(page));
  observe('active after unmount', await activeTitle(page));
  observe(
    'models section still in the page',
    (await page.locator('main [data-page-section]').filter({ hasText: modelsTitle }).count()) > 0,
  );
  await still(page, 'image-settings-unmount', '1-unmounted');

  // The stacked layout's dropdown value must be one of the remaining sections.
  await setViewport(page, 390, 844, 'phone');
  observe('phone dropdown value', await menuState(page));
  observe('phone active', await activeTitle(page));
  await still(page, 'image-settings-unmount', '2-phone');

  // Turning it back on brings the panel and its navigation entry back.
  await page.getByRole('checkbox', { name: image.settings.enableLabel }).check();
  await pause(page, 800);
  observe('sections after turning it back on', await navTitles(page));
  await still(page, 'image-settings-unmount', '3-restored');
};

export const flows = {
  'tab-clearance': tabClearance,
  'edge-cases': edgeCases,
  'phone-menu': phoneMenu,
  'image-settings-unmount': imageSettingsUnmount,
};
