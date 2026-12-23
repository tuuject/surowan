/**
 * The Harness tuning page's flows: an edit that walks the bar through dirty, invalid, discarded and
 * saved; and a navigation walk over the wide section list (jump, focus, lock release, the bottom,
 * and Tab into the section).
 */
import {
  activeTitle,
  barText,
  expect,
  heading,
  navButtons,
  navTitles,
  observe,
  open,
  pause,
  saveAndWait,
  still,
  tabStep,
  text,
  clippedText,
} from './kit.mjs';

const { harness, sectionedPage } = text;
const CHANGED = sectionedPage.marks.changed;
const INVALID = sectionedPage.marks.invalid;

const entry = (titles, title) => titles.find((value) => value.startsWith(title)) ?? null;
const escapeRegExp = (value) => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const FIELD_ERROR = new RegExp(`${escapeRegExp(harness.errors.integer)}|${escapeRegExp(harness.errors.number)}`);

export const harnessEdit = async (page) => {
  await open(page, '/harness', text.layout.nav.harness, harness.groups.budget.title);
  const field = page.getByLabel(harness.fields.max_concurrency.label, { exact: true });
  const save = page.getByRole('main').getByRole('button', { name: harness.save, exact: true });
  const discard = page.getByRole('main').getByRole('button', { name: harness.discard, exact: true });
  const original = await field.inputValue();
  observe('original max_concurrency', original);
  observe('nav before', await navTitles(page));
  observe('bar before', await barText(page));
  await still(page, 'harness-edit', '0-open');

  // A legal change: the section's dot and the bar's count.
  await field.fill(original === '5' ? '6' : '5');
  await expect(page.getByText(harness.pending_one.replace('{{count}}', '1'), { exact: true })).toBeVisible();
  await pause(page);
  const dirtyTitles = await navTitles(page);
  observe('budget entry while dirty', entry(dirtyTitles, harness.groups.budget.title));
  observe('dot shown', (entry(dirtyTitles, harness.groups.budget.title) ?? '').includes(CHANGED));
  observe('bar while dirty', await barText(page));
  observe('save enabled while dirty', !(await save.isDisabled()));
  observe('clipped text while dirty', await clippedText(page));
  await still(page, 'harness-edit', '1-dirty');

  // An illegal value: the error mark, the bar's hint, a disabled save.
  await field.fill('x');
  const fieldError = page.getByText(FIELD_ERROR).first();
  await expect(fieldError).toBeVisible();
  observe('field error text', await fieldError.innerText());
  await pause(page);
  const invalidTitles = await navTitles(page);
  observe('budget entry while invalid', entry(invalidTitles, harness.groups.budget.title));
  observe('error mark shown', (entry(invalidTitles, harness.groups.budget.title) ?? '').includes(INVALID));
  observe('bar while invalid', await barText(page));
  observe('save disabled while invalid', await save.isDisabled());
  // The only edit is invalid, so it is not a change: the bar's discard is disabled too, and the
  // user has to repair the value instead of throwing the edit away.
  observe('discard disabled while invalid', await discard.isDisabled());
  await still(page, 'harness-edit', '2-invalid');

  // A legal change, so the bar can be used again.
  await field.fill(original === '5' ? '6' : '5');
  await expect(page.getByText(harness.pending_one.replace('{{count}}', '1'), { exact: true })).toBeVisible();
  observe('discard enabled again', !(await discard.isDisabled()));

  // Discard: both marks go, the field returns to the saved value.
  await discard.click();
  await pause(page);
  observe('field after discard', await field.inputValue());
  observe('bar after discard', await barText(page));
  observe('nav after discard', await navTitles(page));
  await still(page, 'harness-edit', '3-discarded');

  // A legal change, saved: the bar resets and the field keeps the saved value.
  const changed = original === '5' ? '6' : '5';
  await field.fill(changed);
  await expect(page.getByText(harness.pending_one.replace('{{count}}', '1'), { exact: true })).toBeVisible();
  const saved = await saveAndWait(page, save);
  observe('save answered', `${saved.status()} ${saved.url().replace(new URL(saved.url()).origin, '')}`);
  await pause(page, 900);
  observe('bar after save', await barText(page));
  observe('nav after save', await navTitles(page));
  await still(page, 'harness-edit', '4-saved');

  // Put the fixture back, whatever the flow did above.
  await field.fill(original);
  if (!(await save.isDisabled())) {
    const restored = await saveAndWait(page, save);
    observe('restore answered', restored.status());
  }
  observe('restored max_concurrency', await field.inputValue());
  await still(page, 'harness-edit', '5-restored');
};

export const harnessNav = async (page) => {
  await open(page, '/harness', text.layout.nav.harness, harness.groups.budget.title);
  const titles = (await navTitles(page)).map((value) => value.replace(/，.*$/, ''));
  observe('sections', titles);

  // Each entry: the jump lands the heading in view and takes focus.
  for (let index = 0; index < titles.length; index += 1) {
    await navButtons(page).nth(index).click();
    await pause(page, 500);
    const current = await activeTitle(page);
    const target = heading(page, titles[index]);
    const inView = await target.evaluate((element) => {
      const box = element.getBoundingClientRect();
      return box.top >= 0 && box.top < window.innerHeight;
    });
    const focused = await target.evaluate((element) => document.activeElement === element);
    observe(`jump ${index} ${titles[index]}`, { current, inView, focused });
  }
  await still(page, 'harness-nav', '1-jumped');

  // A jump to an already-aligned section, then the user's own scroll: the lock must release.
  const middle = Math.max(1, Math.floor(titles.length / 2));
  await navButtons(page).nth(middle).click();
  await pause(page, 900);
  observe('after jump to middle', {
    active: await activeTitle(page),
    scrollY: await page.evaluate(() => Math.round(window.scrollY)),
  });
  await page.mouse.move(720, 400);
  await page.mouse.wheel(0, 900);
  await pause(page, 1000);
  observe('after wheel', {
    active: await activeTitle(page),
    scrollY: await page.evaluate(() => Math.round(window.scrollY)),
  });
  await page.keyboard.press('PageDown');
  await pause(page, 900);
  observe('after PageDown', {
    active: await activeTitle(page),
    scrollY: await page.evaluate(() => Math.round(window.scrollY)),
  });
  await still(page, 'harness-nav', '2-released');

  // The very bottom: the last section must be current even when it is short.
  await page.evaluate(() => window.scrollTo({ top: document.body.scrollHeight, behavior: 'auto' }));
  await pause(page, 900);
  observe('at bottom', await activeTitle(page));
  observe('last section', titles.at(-1));
  await still(page, 'harness-nav', '3-bottom');

  // After a jump, Tab continues from the section's heading into the section's own controls.
  await navButtons(page).nth(1).click();
  await pause(page, 600);
  const tabbed = await tabStep(page);
  observe('Tab after jump', tabbed);
  const inside = await page.evaluate((_name) => {
    const element = document.activeElement;
    const section = element?.closest?.('[data-page-section]');
    return section?.querySelector('h2')?.textContent?.trim() ?? null;
  }, titles[1]);
  observe('Tab landed in section', inside);
  await still(page, 'harness-nav', '4-tab');
};

export const flows = { 'harness-edit': harnessEdit, 'harness-nav': harnessNav };
