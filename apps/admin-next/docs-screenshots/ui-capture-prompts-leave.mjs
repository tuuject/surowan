/**
 * Scenes and flows of the question the prompts page asks before an unsaved
 * prompt is dropped, by another prompt or by another page.
 *
 * The scenes and the `prompts-leave-tour-*` flows write nothing. The
 * `prompts-leave-save-*` flows save the first Chat's prompt and restore it.
 */
import { expect } from '@playwright/test';

const DRAFT = '回答尽量简短，先给结论。';

const question = (page) => page.getByRole('alertdialog', { name: /离开这份提示词|Leave this prompt/i });
const keepEditing = (page) => question(page).getByRole('button', { name: /继续编辑|Keep editing/i });
const discard = (page) => question(page).getByRole('button', { name: /放弃修改并离开|Discard and leave/i });
const restoring = (page) => page.getByRole('alertdialog', { name: /恢复到版本|Restore version/i });
const editor = (page) => page.locator('#prompt-text');
/** The rail's rows: the global prompt, then one per Chat. */
const scope = (page, index) => page.locator('main aside button[aria-pressed]').nth(index);
const hold = (page) => page.waitForTimeout(900);

async function expectSelected(page, index) {
  await expect(question(page)).toBeHidden();
  await expect(scope(page, index)).toHaveAttribute('aria-pressed', 'true');
  await expect(editor(page)).toBeVisible();
}

async function openChatPrompt(page) {
  await page.goto('/prompts');
  await expectSelected(page, 0);
  await scope(page, 1).click();
  await expectSelected(page, 1);
}

async function openRestore(page) {
  const button = page.getByRole('button', { name: /^(恢复|Restore)$/ }).filter({ visible: true });
  await button.first().click();
  await expect(restoring(page)).toBeVisible();
}

export const PROMPTS_LEAVE_SCENES = [
  {
    id: 'prompts-leave-switch',
    afterOnly: true,
    async run(page) {
      await openChatPrompt(page);
      await editor(page).fill(DRAFT);
      await scope(page, 0).click();
      await expect(question(page)).toBeVisible();
    },
  },
  {
    id: 'prompts-leave-restore',
    afterOnly: true,
    async run(page) {
      // The fixture's prompts have one version each, and only an older one can be restored.
      await page.route('**/api/prompts/versions?*', async (route) => {
        const response = await route.fetch();
        const view = await response.json();
        const current = { ...view.current, seq: '2' };
        await route.fulfill({
          response,
          json: { ...view, current, items: [current, { ...current, id: '0', seq: '1' }] },
        });
      });
      await openChatPrompt(page);
      await editor(page).fill(DRAFT);
      await openRestore(page);
    },
  },
];

async function tour(page) {
  await openChatPrompt(page);
  await editor(page).fill(DRAFT);
  await hold(page);
  await scope(page, 0).click();
  await expect(question(page)).toBeVisible();
  await hold(page);
  await keepEditing(page).click();
  await expectSelected(page, 1);
  await expect(editor(page)).toHaveText(DRAFT);
  await hold(page);
  await page.evaluate(() => window.history.back());
  await expect(question(page)).toBeVisible();
  await hold(page);
  await discard(page).click();
  await expectSelected(page, 0);
  await expect(editor(page)).not.toHaveText(DRAFT);
  await hold(page);
  await scope(page, 1).click();
  await expectSelected(page, 1);
  await expect(editor(page)).not.toHaveText(DRAFT);
  await hold(page);
}

async function saveThenSwitch(page) {
  await openChatPrompt(page);
  const before = await editor(page).innerText();
  await editor(page).fill(DRAFT);
  await page.getByRole('button', { name: /保存并应用|Save and apply/i }).click();
  await expect(page.getByRole('status').filter({ hasText: /提示词已保存，|Prompt saved\. / })).toBeVisible();
  await hold(page);
  await scope(page, 0).click();
  await expectSelected(page, 0);
  await hold(page);
  await scope(page, 1).click();
  await expectSelected(page, 1);
  await expect(editor(page)).toHaveText(DRAFT);
  await openRestore(page);
  await hold(page);
  await restoring(page).getByRole('button').last().click();
  await expect(restoring(page)).toBeHidden();
  await expect.poll(() => editor(page).innerText()).toBe(before);
  await hold(page);
}

const MOBILE = { id: 'mobile', width: 390, height: 844 };

export const PROMPTS_LEAVE_FLOWS = [
  { id: 'prompts-leave-tour-desktop', run: tour },
  { id: 'prompts-leave-tour-mobile', viewport: MOBILE, run: tour },
  { id: 'prompts-leave-save-desktop', run: saveThenSwitch },
  { id: 'prompts-leave-save-mobile', viewport: MOBILE, run: saveThenSwitch },
];
