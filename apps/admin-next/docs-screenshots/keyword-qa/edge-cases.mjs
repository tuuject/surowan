/** Edge cases: 300-character keywords, 15 chips, phone widths, cancel discard and double-click save. */
import {
  apiState,
  assert,
  buttonGeometry,
  chipLayout,
  chipTexts,
  closeDialog,
  connectionActionStatus,
  editableChips,
  expect,
  locatorRect,
  mark,
  openParticipation,
  pageMetrics,
  patchResponse,
  pause,
  settled,
  showSection,
  still,
  TG_GROUP,
  takeWrites,
  text,
  toasts,
} from './kit.mjs';

export const flows = {
  async 'edge-cases'(page) {
    const tg = text.pages.telegram;
    const chats = text.pages.chats;
    const form = text.connection;
    const flow = 'edge-cases';

    await page.goto('/telegram');
    await expect(page.getByRole('main')).toBeVisible();
    await settled(page);
    const panel = page.getByRole('region', { name: tg.triggerKeywordsTitle });
    await expect(panel).toBeVisible();
    await pause(page, 350);
    const description = await panel.locator('p').first().innerText();
    mark('telegram panel description', description);
    mark('telegram panel description checks', {
      hasAskOnly: description.includes('仅 /ask 唤起的群'),
      hasAtOnly: description.includes('仅 @机器人'),
      hasCaption: description.includes('caption'),
    });
    const input = panel.getByPlaceholder(tg.triggerKeywordsPlaceholder);
    const add = panel.getByRole('button', { name: tg.triggerKeywordsAdd, exact: true });
    const save = page.getByRole('button', { name: form.save, exact: true });
    const discard = page.getByRole('button', { name: form.discard, exact: true });
    const actionStatus = () => connectionActionStatus(page).innerText();
    mark('telegram panel add button geometry', await buttonGeometry(add));

    // Only a pending input still enables discard and gets cleared by it.
    await input.fill('草稿');
    await pause(page, 200);
    mark('draft-only state', {
      chips: await chipTexts(panel),
      draft: await input.inputValue(),
      discardEnabled: await discard.isEnabled(),
      saveEnabled: await save.isEnabled(),
      status: await actionStatus(),
    });
    await panel.scrollIntoViewIfNeeded();
    await pause(page, 120);
    await still(page, flow, '0-draft-only');
    takeWrites();
    await discard.click();
    await pause(page, 350);
    mark('writes on draft-only discard', takeWrites());
    mark('draft-only discard result', {
      chips: await chipTexts(panel),
      draft: await input.inputValue(),
      discardEnabled: await discard.isEnabled(),
    });

    const longKeyword = 'k'.repeat(300);
    mark('long keyword length', longKeyword.length);
    mark('keyword input maxlength', await input.getAttribute('maxlength'));
    await input.fill(longKeyword);
    await input.press('Enter');
    await pause(page, 350);
    const desktopChip = await chipLayout(editableChips(panel).first());
    mark('long chip layout at 1280', desktopChip);
    assert.strictEqual(desktopChip.textLength, 300);
    assert.strictEqual(desktopChip.overflow, false);
    assert.strictEqual(desktopChip.inViewportX, true);
    assert.strictEqual(desktopChip.removeButton?.insideChip, true);
    assert.strictEqual(desktopChip.removeButton?.inViewportX, true);
    assert.strictEqual(desktopChip.removeButton?.inViewportY, true);
    const desktopPanel = await panel.evaluate((el) => {
      const rect = el.getBoundingClientRect();
      return {
        width: Math.round(rect.width),
        scrollWidth: el.scrollWidth,
        clientWidth: el.clientWidth,
      };
    });
    mark('panel metrics with long keyword', desktopPanel);
    assert.ok(desktopPanel.scrollWidth <= desktopPanel.clientWidth + 1);
    const desktopPage = await pageMetrics(page);
    mark('page metrics with long keyword', desktopPage);
    assert.strictEqual(desktopPage.horizontalOverflow, false);
    await panel.scrollIntoViewIfNeeded();
    await pause(page, 150);
    await still(page, flow, '1-long-keyword');

    takeWrites();
    const longSaved = await patchResponse(page, 'telegram', () => save.click());
    assert.strictEqual(longSaved.status(), 200);
    await expect(connectionActionStatus(page)).toHaveText(form.unchanged);
    await pause(page, 500);
    mark('long keyword save writes', takeWrites());
    mark('long keyword save toasts', await toasts(page));
    const longApi = await apiState(page);
    mark('long keyword api', longApi);
    assert.deepStrictEqual(longApi.telegramKeywords.saved, [longKeyword]);
    assert.deepStrictEqual(longApi.telegramKeywords.active, [longKeyword]);
    await page.getByRole('region', { name: tg.triggerKeywordsTitle }).scrollIntoViewIfNeeded();
    await pause(page, 120);
    await still(page, flow, '2-long-saved');

    await editableChips(panel).first().getByRole('button').click();
    await pause(page, 200);
    const clearSaved = await patchResponse(page, 'telegram', () => save.click());
    assert.strictEqual(clearSaved.status(), 200);
    await expect(connectionActionStatus(page)).toHaveText(form.unchanged);
    const clearedLong = await apiState(page);
    assert.deepStrictEqual(clearedLong.telegramKeywords.saved, []);
    assert.deepStrictEqual(clearedLong.telegramKeywords.active, []);
    await pause(page, 400);

    for (let index = 1; index <= 15; index += 1) {
      await input.fill(`关键词${String(index).padStart(2, '0')}`);
      await input.press('Enter');
      await pause(page, 45);
    }
    await pause(page, 400);
    mark('15 chips count', await editableChips(panel).count());
    mark(
      '15 chips wrap metrics',
      await editableChips(panel)
        .first()
        .locator('xpath=ancestor::ul')
        .evaluate((list) => {
          const rect = list.getBoundingClientRect();
          const rows = new Set([...list.children].map((item) => Math.round(item.getBoundingClientRect().top))).size;
          return {
            rows,
            height: Math.round(rect.height),
            width: Math.round(rect.width),
            itemCount: list.children.length,
            scrollWidth: list.scrollWidth,
            clientWidth: list.clientWidth,
          };
        }),
    );
    mark('add button geometry with 15 chips', await buttonGeometry(add));
    await panel.scrollIntoViewIfNeeded();
    await pause(page, 150);
    await still(page, flow, '3-fifteen-keywords');

    takeWrites();
    await page.getByRole('button', { name: form.discard, exact: true }).click();
    await pause(page, 350);
    mark('writes after discarding 15', takeWrites());
    await expect(connectionActionStatus(page)).toHaveText(form.unchanged);
    mark('chips after discarding 15', await editableChips(panel).count());

    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto('/telegram');
    await expect(page.getByRole('main')).toBeVisible();
    await settled(page);
    await expect(connectionActionStatus(page)).toHaveText(form.unchanged);
    await pause(page, 400);
    const phonePanel = page.getByRole('region', { name: tg.triggerKeywordsTitle });
    const phoneInput = phonePanel.getByPlaceholder(tg.triggerKeywordsPlaceholder);
    const phoneAdd = phonePanel.getByRole('button', { name: tg.triggerKeywordsAdd, exact: true });
    mark('phone telegram page metrics', await pageMetrics(page));
    mark(
      'phone telegram panel metrics',
      await phonePanel.evaluate((el) => {
        const rect = el.getBoundingClientRect();
        return {
          left: Math.round(rect.left),
          right: Math.round(rect.right),
          width: Math.round(rect.width),
          scrollWidth: el.scrollWidth,
          clientWidth: el.clientWidth,
        };
      }),
    );
    mark('phone telegram input rect', await locatorRect(phoneInput));
    mark('phone telegram add button geometry', await buttonGeometry(phoneAdd));
    mark('phone telegram add button rect', await locatorRect(phoneAdd));
    mark('phone telegram add button visible', await phoneAdd.isVisible());
    await phonePanel.scrollIntoViewIfNeeded();
    await pause(page, 150);
    await still(page, flow, '4-phone-telegram');
    await phoneInput.fill('手机添加');
    await phoneAdd.click();
    await pause(page, 250);
    mark('phone telegram add click chip', await chipTexts(phonePanel));
    await editableChips(phonePanel).first().getByRole('button').click();
    await pause(page, 200);
    await phoneInput.fill(longKeyword);
    await phoneInput.press('Enter');
    await pause(page, 350);
    const phoneLongChipLocator = editableChips(phonePanel).first();
    await phoneLongChipLocator.scrollIntoViewIfNeeded();
    await pause(page, 150);
    const phoneLongChip = await chipLayout(phoneLongChipLocator);
    mark('phone long chip layout at 390', phoneLongChip);
    assert.strictEqual(phoneLongChip.textLength, 300);
    assert.strictEqual(phoneLongChip.overflow, false);
    assert.strictEqual(phoneLongChip.inViewportX, true);
    assert.strictEqual(phoneLongChip.removeButton?.insideChip, true);
    assert.strictEqual(phoneLongChip.removeButton?.inViewportX, true);
    assert.strictEqual(phoneLongChip.removeButton?.inViewportY, true);
    const phoneLongPanel = await phonePanel.evaluate((el) => {
      const rect = el.getBoundingClientRect();
      return {
        left: Math.round(rect.left),
        right: Math.round(rect.right),
        width: Math.round(rect.width),
        scrollWidth: el.scrollWidth,
        clientWidth: el.clientWidth,
      };
    });
    mark('phone telegram panel metrics with long chip', phoneLongPanel);
    assert.ok(phoneLongPanel.scrollWidth <= phoneLongPanel.clientWidth + 1);
    const phoneLongPage = await pageMetrics(page);
    mark('phone telegram page metrics with long chip', phoneLongPage);
    assert.strictEqual(phoneLongPage.horizontalOverflow, false);
    await still(page, flow, '4-phone-telegram-long');
    await phoneLongChipLocator.getByRole('button').click();
    await pause(page, 200);

    await page.goto('/discord');
    await expect(page.getByRole('main')).toBeVisible();
    await settled(page);
    await expect(connectionActionStatus(page)).toHaveText(form.unchanged);
    await pause(page, 400);
    const phoneDiscordPanel = page.getByRole('region', { name: tg.triggerKeywordsTitle });
    const phoneDiscordDescription = await phoneDiscordPanel.locator('p').first().innerText();
    const phoneDiscordInput = phoneDiscordPanel.getByPlaceholder(tg.triggerKeywordsPlaceholder);
    const phoneDiscordAdd = phoneDiscordPanel.getByRole('button', { name: tg.triggerKeywordsAdd, exact: true });
    mark('phone discord page metrics', await pageMetrics(page));
    mark(
      'phone discord panel metrics',
      await phoneDiscordPanel.evaluate((el) => {
        const rect = el.getBoundingClientRect();
        return {
          left: Math.round(rect.left),
          right: Math.round(rect.right),
          width: Math.round(rect.width),
          scrollWidth: el.scrollWidth,
          clientWidth: el.clientWidth,
        };
      }),
    );
    mark('phone discord description', phoneDiscordDescription);
    mark('phone discord description contains caption', phoneDiscordDescription.includes('caption'));
    mark('phone discord input rect', await locatorRect(phoneDiscordInput));
    mark('phone discord add button geometry', await buttonGeometry(phoneDiscordAdd));
    mark('phone discord add button rect', await locatorRect(phoneDiscordAdd));
    mark('phone discord add button visible', await phoneDiscordAdd.isVisible());
    await phoneDiscordPanel.scrollIntoViewIfNeeded();
    await pause(page, 150);
    await still(page, flow, '5-phone-discord');
    await phoneDiscordInput.fill('手机公告');
    await phoneDiscordAdd.click();
    await pause(page, 250);
    mark('phone discord add click chip', await chipTexts(phoneDiscordPanel));
    await editableChips(phoneDiscordPanel).first().getByRole('button').click();
    await pause(page, 200);

    const phoneDialog = await openParticipation(page, '/chats', TG_GROUP);
    mark(
      'phone dialog metrics',
      await phoneDialog.evaluate((el) => {
        const rect = el.getBoundingClientRect();
        const style = getComputedStyle(el);
        return {
          left: Math.round(rect.left),
          right: Math.round(rect.right),
          top: Math.round(rect.top),
          width: Math.round(rect.width),
          height: Math.round(rect.height),
          scrollWidth: el.scrollWidth,
          clientWidth: el.clientWidth,
          computedWidth: style.width,
          maxWidth: style.maxWidth,
        };
      }),
    );
    const phoneDialogInput = phoneDialog.getByPlaceholder(chats.keywordsPlaceholder);
    const phoneDialogAdd = phoneDialog.getByRole('button', { name: chats.keywordsAdd, exact: true });
    mark('phone dialog input rect', await locatorRect(phoneDialogInput));
    mark('phone dialog add button geometry', await buttonGeometry(phoneDialogAdd));
    mark('phone dialog add button rect', await locatorRect(phoneDialogAdd));
    mark('phone dialog page metrics', await pageMetrics(page));
    await showSection(phoneDialog);
    await still(page, flow, '6-phone-dialog');
    await phoneDialogInput.fill('手机弹窗');
    await phoneDialogAdd.click();
    await pause(page, 250);
    mark('phone dialog add click chip', await chipTexts(phoneDialog));
    await phoneDialogInput.fill(longKeyword);
    await phoneDialogInput.press('Enter');
    await pause(page, 350);
    const phoneDialogLongChipLocator = editableChips(phoneDialog).last();
    await phoneDialogLongChipLocator.scrollIntoViewIfNeeded();
    await pause(page, 150);
    const phoneDialogLongChip = await chipLayout(phoneDialogLongChipLocator);
    mark('phone dialog long chip layout at 390', phoneDialogLongChip);
    assert.strictEqual(phoneDialogLongChip.textLength, 300);
    assert.strictEqual(phoneDialogLongChip.overflow, false);
    assert.strictEqual(phoneDialogLongChip.inViewportX, true);
    assert.strictEqual(phoneDialogLongChip.removeButton?.insideChip, true);
    assert.strictEqual(phoneDialogLongChip.removeButton?.inViewportX, true);
    assert.strictEqual(phoneDialogLongChip.removeButton?.inViewportY, true);
    const phoneDialogLongMetrics = await phoneDialog.evaluate((el) => {
      const rect = el.getBoundingClientRect();
      return {
        left: Math.round(rect.left),
        right: Math.round(rect.right),
        top: Math.round(rect.top),
        height: Math.round(rect.height),
        scrollWidth: el.scrollWidth,
        clientWidth: el.clientWidth,
      };
    });
    mark('phone dialog metrics with long chip', phoneDialogLongMetrics);
    assert.ok(phoneDialogLongMetrics.scrollWidth <= phoneDialogLongMetrics.clientWidth + 1);
    const phoneDialogLongPage = await pageMetrics(page);
    mark('phone dialog page metrics with long chip', phoneDialogLongPage);
    assert.strictEqual(phoneDialogLongPage.horizontalOverflow, false);
    await showSection(phoneDialog);
    await still(page, flow, '6-phone-dialog-long');
    await closeDialog(page);

    await page.setViewportSize({ width: 1280, height: 800 });
    const dialog = await openParticipation(page, '/chats', TG_GROUP);
    const keywordInput = dialog.getByPlaceholder(chats.keywordsPlaceholder);
    await keywordInput.fill('临时');
    await keywordInput.press('Enter');
    await pause(page, 250);
    mark('chips before cancel', await chipTexts(dialog));
    await closeDialog(page);
    const dialog2 = await openParticipation(page, '/chats', TG_GROUP);
    mark('chips after cancel + reopen', await chipTexts(dialog2));
    await showSection(dialog2);
    await still(page, flow, '7-cancel-discard');

    const doubleInput = dialog2.getByPlaceholder(chats.keywordsPlaceholder);
    await doubleInput.fill('双击');
    await doubleInput.press('Enter');
    await pause(page, 250);
    takeWrites();
    const saveButton = page.getByRole('button', { name: text.pages.chats.options.save, exact: true });
    let doubleClickError = null;
    try {
      await saveButton.dblclick();
    } catch (error) {
      doubleClickError = error instanceof Error ? error.message.split('\n')[0] : String(error);
    }
    await pause(page, 750);
    mark('double click save error', doubleClickError);
    mark('writes after double click save', takeWrites());
    mark('options status after double click', await page.locator('#chat-options-status').innerText());
    mark('toasts after double click save', await toasts(page));
    mark('api after double click save', await apiState(page));
    await showSection(dialog2);
    await still(page, flow, '8-double-save');
  },
};
