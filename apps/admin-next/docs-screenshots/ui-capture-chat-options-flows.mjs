/** Recorded flows of the Chat options page for `ui-capture.mjs record`. */
import { strict as assert } from 'node:assert';
import { expect } from '@playwright/test';
import { CHANNEL, GROUP, openRowDetails, PRIVATE, stubPrivateChat } from './ui-capture-chat-options-kit.mjs';

/** Opens the Chats list on one host for a flow. */
async function flowOpenChats(page, host = 'telegram') {
  await page.goto(`/chats${host === 'discord' ? '?host=discord' : ''}`);
  await page.getByRole('main').waitFor();
  await page.locator('[data-testid="chat-edit"]:visible').first().waitFor();
}

/** Clicks the row's pencil and waits for the sectioned page. */
async function flowOpenOptions(page, id) {
  const row = page.locator('tbody tr:visible, li[data-chat-card]:visible').filter({ hasText: id }).first();
  await expect(row).toBeVisible();
  await row.getByTestId('chat-edit').click();
  await page.waitForURL(/\/chats\/[^/]+/);
  await page.locator('[data-page-section="basic"]').waitFor();
}

/** The action bar's status line. */
const flowStatus = (page) => page.locator('#chat-options-status');

/** Saves through the floating bar and waits for the PATCH to land and the status to settle. */
async function flowSave(page) {
  const response = page.waitForResponse(
    (reply) => reply.request().method() === 'PATCH' && /\/api\/chats\/[^?]+\?/.test(reply.url()),
  );
  await page.getByRole('button', { name: /保存并应用|Save and apply/i }).click();
  const saved = await response;
  assert(saved.ok(), `the save failed: ${saved.status()}`);
  await expect(flowStatus(page)).toContainText(/没有修改|No changes/i);
}

/** The group memory section of the options page. */
const groupMemorySection = (page) => page.locator('[data-page-section="groupMemory"]');

/** The switch that opens `/pause` to every member, in the Basics section. */
const memberPauseSwitch = (page) =>
  page.locator('[data-page-section="basic"]').getByRole('switch', { name: /用 \/pause 暂停|pause with \/pause/i });

/** Holds a state long enough for someone watching the recording to read it. */
const flowHold = (page) => page.waitForTimeout(1100);

/** Scrolls the member-pause switch clear of the sticky bar and shows its current state. */
async function flowShowMemberPause(page, on) {
  const toggle = memberPauseSwitch(page);
  await toggle.evaluate((element) => element.scrollIntoView({ block: 'center' }));
  await expect(toggle).toBeChecked({ checked: on });
  await flowHold(page);
}

/** Reloads the options page and checks that the saved switch came back. */
async function flowReloadMemberPause(page, on) {
  await page.reload();
  await flowShowMemberPause(page, on);
  await expect(flowStatus(page)).toContainText(/没有修改|No changes/i);
}

/** Goes back to the list and reads 「谁能暂停」 in the row's expanded details. */
async function flowPauseFact(page, id, wording) {
  await page.getByRole('link', { name: /返回会话列表|Back to Chats/i }).click();
  await page.waitForURL((url) => url.pathname === '/chats');
  await openRowDetails(page, id);
  const details = page.locator('[data-chat-details]:visible').first();
  const fact = details.locator('dl > div').filter({ has: page.getByText(/^(谁能暂停|Who can pause)$/) });
  await expect(fact.locator('dd')).toHaveText(wording);
  await fact.evaluate((element) => element.scrollIntoView({ block: 'center' }));
  await flowHold(page);
}

/** Toggle, discard, toggle again, save, reload, read the list, then put the fixture back. */
async function flowMemberPause(page, id, host) {
  const toggle = memberPauseSwitch(page);
  await flowOpenChats(page, host);
  await flowOpenOptions(page, id);
  await flowShowMemberPause(page, false);
  await toggle.check();
  await expect(flowStatus(page)).toContainText(/1 项未保存|1 unsaved/i);
  await flowHold(page);
  await page.getByRole('button', { name: /放弃修改|Discard changes/i }).click();
  await expect(toggle).not.toBeChecked();
  await expect(flowStatus(page)).toContainText(/没有修改|No changes/i);
  await flowHold(page);
  await toggle.check();
  await flowHold(page);
  await flowSave(page);
  await flowHold(page);
  await flowReloadMemberPause(page, true);
  await flowPauseFact(page, id, /^(所有成员|All members)$/);
  // Put the fixture back, and check that switching off survives a reload too.
  await flowOpenOptions(page, id);
  await flowShowMemberPause(page, true);
  await toggle.uncheck();
  await expect(flowStatus(page)).toContainText(/1 项未保存|1 unsaved/i);
  await flowHold(page);
  await flowSave(page);
  await flowReloadMemberPause(page, false);
  await flowPauseFact(page, id, /^(仅机器人管理员|Bot admins only)$/);
}

/** The question an options page with unsaved changes asks before it is left. */
const leaveDialog = (page) => page.getByRole('alertdialog', { name: /离开这个页面|Leave this page/i });

/** Shows the question, answers 「继续编辑」 and checks that the address and the draft stayed. */
async function flowKeepEditing(page) {
  const dialog = leaveDialog(page);
  await expect(dialog).toBeVisible();
  await flowHold(page);
  await dialog.getByRole('button', { name: /继续编辑|Keep editing/i }).click();
  await expect(dialog).toBeHidden();
  await expect(page).toHaveURL(new RegExp(`/chats/${GROUP}`));
  await expect(page.locator('#chat-language')).toHaveValue('de');
  await flowHold(page);
}

/** Opens the phone navigation drawer and taps the Telegram page. */
async function flowDrawerTelegram(page) {
  await page.getByRole('button', { name: /打开导航|Open navigation/i }).click();
  const link = page.getByRole('dialog').locator('a[href="/telegram"]');
  await expect(link).toBeVisible();
  await flowHold(page);
  await link.click();
}

/**
 * Answers a save as applied and keeps showing the saved language, without
 * writing anything: a real write would leave the fixture waiting for a restart.
 */
async function flowStubLanguageSave(page) {
  let language = null;
  await page.route(/\/api\/chats(\/[^?]+)?\?host=telegram/, async (route) => {
    const save = route.request().method() === 'PATCH';
    if (save) {
      language = route.request().postDataJSON().settings.language;
    }
    const list = await (await page.request.get('/api/chats?host=telegram')).json();
    list.items.find((item) => item.id === GROUP).saved.language = language;
    const apply = { applied: ['chat'], restart_required: [], rejected: [] };
    await route.fulfill({ json: save ? { ...list, apply } : list });
  });
}

/**
 * The recorded flows. Each is a user's walk through the options page; every
 * flow that writes puts the fixture back before it ends.
 */
export const CHAT_OPTIONS_FLOWS = [
  {
    id: 'chat-options-edit-save',
    async run(page) {
      await flowOpenChats(page);
      await flowOpenOptions(page, GROUP);
      // Two sections: the language and the group memory idle window.
      await page.locator('#chat-language').selectOption('en-US');
      const memory = groupMemorySection(page);
      await memory.getByRole('switch').first().check();
      await memory.getByLabel(/静默分钟数|idle minutes/i).fill('45');
      await expect(flowStatus(page)).toContainText(/项未保存|unsaved/i);
      assert((await page.getByText('，有未保存修改').count()) >= 2, 'the changed sections carry no nav mark');
      await flowSave(page);
      await expect(page.locator('#chat-language')).toHaveValue('en-US');
      await expect(memory.getByRole('switch').first()).toBeChecked();
      // Put the fixture back.
      await page.locator('#chat-language').selectOption('');
      await memory.getByRole('switch').first().uncheck();
      await flowSave(page);
      await page.getByRole('link', { name: /返回会话列表|Back to Chats/i }).click();
      await page.waitForURL((url) => url.pathname === '/chats');
    },
  },
  {
    id: 'chat-options-discard-invalid',
    async run(page) {
      await flowOpenChats(page);
      await flowOpenOptions(page, GROUP);
      // A duplicate Topic id: the error sits under the Topic field.
      await page.getByLabel(/话题 ID|Topic IDs/i).fill('1, 1');
      await expect(page.getByLabel(/话题 ID|Topic IDs/i)).toHaveAttribute('aria-invalid', 'true');
      await expect(page.locator('[data-page-section="basic"]').getByText(/不重复/)).toBeVisible();
      // Custom active hours with no window at all: a section-level alert.
      const participation = page.locator('[data-page-section="participation"]');
      await participation.getByRole('radio', { name: /自定义活跃时段|custom (?:active )?periods/i }).check();
      await expect(participation.getByRole('alert')).toContainText(/至少添加一个时段|at least one period/i);
      // Group memory on, with the idle window cleared: the error is on the field.
      const memory = groupMemorySection(page);
      await memory.getByRole('switch').first().check();
      await memory.getByLabel(/静默分钟数|idle minutes/i).fill('');
      await expect(memory.getByLabel(/静默分钟数|idle minutes/i)).toHaveAttribute('aria-invalid', 'true');
      await expect(memory.getByText(/请输入.*1440/)).toBeVisible();
      await expect(flowStatus(page)).toContainText(/有字段需要修正|needs attention/i);
      await expect(page.getByRole('button', { name: /保存并应用|Save and apply/i })).toBeDisabled();
      await page.getByRole('button', { name: /放弃修改|Discard changes/i }).click();
      await expect(flowStatus(page)).toContainText(/没有修改|No changes/i);
      await expect(page.getByLabel(/话题 ID|Topic IDs/i)).toHaveValue('');
      await expect(memory.getByRole('switch').first()).not.toBeChecked();
    },
  },
  {
    id: 'chat-options-conflict',
    async run(page) {
      await flowOpenChats(page);
      const path = `/api/chats/${GROUP}?host=telegram`;
      const settings = { topic_ids: null, provider: null, model: null, thinking_level: null };
      // Start from a known state: an earlier run may have left the language set.
      const initial = await (await page.request.get('/api/chats?host=telegram')).json();
      await page.request.patch(path, {
        headers: { 'if-match': initial.revision },
        data: { settings: { ...settings, language: null } },
      });
      const view = await (await page.request.get('/api/chats?host=telegram')).json();
      await flowOpenOptions(page, GROUP);
      await page.locator('#chat-language').selectOption('de');
      // Another writer changes the file while this page is editing. The settings
      // part carries every field the single-route parser requires.
      const external = await page.request.patch(path, {
        headers: { 'if-match': view.revision },
        data: { settings: { ...settings, language: 'fr' } },
      });
      assert(external.ok(), `the external write failed: ${external.status()}`);
      const response = page.waitForResponse(
        (reply) => reply.request().method() === 'PATCH' && reply.url().includes(`/api/chats/${GROUP}`),
      );
      await page.getByRole('button', { name: /保存并应用|Save and apply/i }).click();
      const conflict = await response;
      assert(conflict.status() === 409, `expected a 409, got ${conflict.status()}`);
      await expect(page.getByRole('alert')).toContainText(/配置文件被别处修改|configuration changed elsewhere/i);
      // Reload discards the local edit and follows the file.
      await page.getByRole('button', { name: /重新加载|Reload/i }).click();
      await expect(flowStatus(page)).toContainText(/没有修改|No changes/i);
      await expect(page.locator('#chat-language')).toHaveValue('fr');
      // Put the fixture back. The revision comes from the list; there is no single-Chat GET.
      const after = await (await page.request.get('/api/chats?host=telegram')).json();
      const restore = await page.request.patch(path, {
        headers: { 'if-match': after.revision },
        data: { settings: { ...settings, language: null } },
      });
      assert(restore.ok(), `the restore failed: ${restore.status()}`);
    },
  },
  {
    id: 'chat-options-model-in-use',
    async run(page) {
      // The fixture's group has no running invocation, so the refusal is stubbed:
      // every save without `abort_running` is refused, the confirmed one goes through.
      const guard = /\/api\/chats\/[^?]+\?/;
      await page.route(guard, async (route) => {
        if (route.request().method() !== 'PATCH') {
          await route.fallback();
          return;
        }
        if (route.request().postDataJSON()?.abort_running === true) {
          await route.fallback();
          return;
        }
        await route.fulfill({
          status: 409,
          json: { error: 'model_in_use', message: 'The model is in use', running_invocations: 2 },
        });
      });
      await flowOpenChats(page);
      await flowOpenOptions(page, GROUP);
      await page.getByLabel(/主模型|Agent model/i).selectOption({ index: 1 });
      const save = page.getByRole('button', { name: /保存并应用|Save and apply/i });
      const dialog = page.getByRole('alertdialog');
      await save.click();
      await expect(dialog).toBeVisible();
      await expect(dialog).toContainText(/2 次|2 /);
      await dialog.getByRole('button', { name: /取消|Cancel/i }).click();
      await expect(dialog).toBeHidden();
      await expect(flowStatus(page)).toContainText(/项未保存|unsaved/i);
      await save.click();
      await expect(dialog).toBeVisible();
      const response = page.waitForResponse(
        (reply) => reply.request().method() === 'PATCH' && reply.request().postDataJSON()?.abort_running === true,
      );
      await dialog.getByRole('button', { name: /终止并切换|Stop and switch/i }).click();
      const confirmed = await response;
      assert(confirmed.ok(), `the confirmed save failed: ${confirmed.status()}`);
      await expect(dialog).toBeHidden();
      await expect(flowStatus(page)).toContainText(/没有修改|No changes/i);
      // Put the fixture back.
      await page.unroute(guard);
      await page.getByLabel(/主模型|Agent model/i).selectOption('inherit');
      await flowSave(page);
    },
  },
  {
    id: 'chat-options-private-discord',
    async run(page) {
      await stubPrivateChat(page);
      await flowOpenChats(page);
      await flowOpenOptions(page, PRIVATE);
      await expect(page.getByRole('heading', { name: /会话选项|Chat options/i })).toBeVisible();
      await page.getByRole('link', { name: /返回会话列表|Back to Chats/i }).click();
      await page.waitForURL((url) => url.pathname === '/chats');
      assert(!page.url().includes('host=discord'), 'the Telegram list came back on another host');
      // Over to Discord and back; the list stays on that host.
      await page.getByRole('tab', { name: 'Discord' }).click();
      await page.waitForURL(/host=discord/);
      await flowOpenOptions(page, CHANNEL);
      await expect(page.getByRole('heading', { name: /频道选项|Channel options/i })).toBeVisible();
      await page.getByRole('link', { name: /返回会话列表|Back to Chats/i }).click();
      await page.waitForURL(/host=discord/);
      await expect(
        page.locator('tbody tr:visible, li[data-chat-card]:visible').filter({ hasText: CHANNEL }).first(),
      ).toBeVisible();
    },
  },
  {
    id: 'chat-options-mobile',
    viewport: { id: 'mobile', width: 390, height: 844 },
    async run(page) {
      await flowOpenChats(page);
      await flowOpenOptions(page, GROUP);
      // The stacked dropdown jumps to the last section.
      const jump = page.locator('main').locator('button[role="combobox"]').first();
      await jump.click();
      const listbox = page.getByRole('listbox');
      await expect(listbox).toBeVisible();
      await listbox.getByRole('option', { name: /群聊记忆|Group memory/i }).click();
      const memory = groupMemorySection(page);
      await expect(memory).toBeInViewport();
      await memory.getByRole('switch').first().check();
      await memory.getByLabel(/静默分钟数|idle minutes/i).fill('60');
      await flowSave(page);
      await memory.getByRole('switch').first().uncheck();
      await flowSave(page);
    },
  },
  {
    id: 'chat-options-member-pause-group',
    async run(page) {
      await flowMemberPause(page, GROUP, 'telegram');
    },
  },
  {
    id: 'chat-options-member-pause-discord',
    async run(page) {
      await flowMemberPause(page, CHANNEL, 'discord');
    },
  },
  {
    id: 'chat-options-member-pause-mobile',
    viewport: { id: 'mobile', width: 390, height: 844 },
    async run(page) {
      const toggle = memberPauseSwitch(page);
      await flowOpenChats(page);
      await flowOpenOptions(page, GROUP);
      await flowShowMemberPause(page, false);
      await toggle.check();
      await expect(flowStatus(page)).toContainText(/1 项未保存|1 unsaved/i);
      await flowHold(page);
      await flowSave(page);
      await flowHold(page);
      await flowReloadMemberPause(page, true);
      await flowPauseFact(page, GROUP, /^(所有成员|All members)$/);
      // Put the fixture back.
      await flowOpenOptions(page, GROUP);
      await flowShowMemberPause(page, true);
      await toggle.uncheck();
      await expect(flowStatus(page)).toContainText(/1 项未保存|1 unsaved/i);
      await flowHold(page);
      await flowSave(page);
      await flowReloadMemberPause(page, false);
    },
  },
  {
    id: 'chat-options-leave-desktop',
    async run(page) {
      await flowOpenChats(page);
      await flowOpenOptions(page, GROUP);
      await page.locator('#chat-language').selectOption('de');
      await expect(flowStatus(page)).toContainText(/1 项未保存|1 unsaved/i);
      await flowHold(page);
      await page.getByRole('link', { name: /返回会话列表|Back to Chats/i }).click();
      await flowKeepEditing(page);
      await page.evaluate(() => window.history.back());
      await flowKeepEditing(page);
      await page.locator('nav a[href="/telegram"]:visible').first().click();
      await expect(leaveDialog(page)).toBeVisible();
      await flowHold(page);
      await leaveDialog(page)
        .getByRole('button', { name: /放弃修改并离开|Discard and leave/i })
        .click();
      await page.waitForURL((url) => url.pathname === '/telegram');
      await flowHold(page);
    },
  },
  {
    id: 'chat-options-leave-mobile',
    viewport: { id: 'mobile', width: 390, height: 844 },
    async run(page) {
      await flowStubLanguageSave(page);
      await flowOpenChats(page);
      await flowOpenOptions(page, GROUP);
      await page.locator('#chat-language').selectOption('de');
      await expect(flowStatus(page)).toContainText(/1 项未保存|1 unsaved/i);
      await flowHold(page);
      await flowDrawerTelegram(page);
      await flowKeepEditing(page);
      await flowSave(page);
      // The notification and the save bar are on screen together, one above the other.
      const toast = page.getByRole('status').filter({ hasText: /已生效|Applied/i });
      await expect(toast).toBeVisible();
      const above = await toast.boundingBox();
      const below = await flowStatus(page).boundingBox();
      assert(above.y + above.height <= below.y, 'the notification covers the save bar');
      await flowHold(page);
      await flowDrawerTelegram(page);
      await page.waitForURL((url) => url.pathname === '/telegram');
      await expect(leaveDialog(page)).toBeHidden();
      await flowHold(page);
    },
  },
];
