/** Telegram group participation dialog flows: per-Chat keywords and the explicit-only mode. */
import {
  apiState,
  assert,
  buttonGeometry,
  chatsRow,
  chipTexts,
  editableChips,
  expect,
  mark,
  openParticipation,
  pause,
  readonlyTags,
  settled,
  still,
  TG_GROUP,
  TG_PRIVATE,
  takeWrites,
  text,
  toasts,
} from './kit.mjs';

export const flows = {
  async 'tg-chat-keywords'(page) {
    const chats = text.pages.chats;
    const flow = 'tg-chat-keywords';

    // Seed context: the private/positive-id row has no participation editor in its menu.
    await page.goto('/chats');
    await expect(page.getByRole('main')).toBeVisible();
    await settled(page);
    const privateRow = chatsRow(page, TG_PRIVATE);
    if ((await privateRow.count()) > 0) {
      await privateRow.locator('[data-testid="chat-edit"]').click();
      await expect(page).toHaveURL(/\/chats\//);
      await pause(page, 250);
      mark(
        'private options participation section count',
        await page.locator('[data-page-section="participation"]').count(),
      );
      await page.goto('/chats');
      await pause(page, 200);
    }

    const dialog = await openParticipation(page, '/chats', TG_GROUP);
    const dialogText = (await dialog.innerText()).replace(/\s+/g, ' ');
    mark('telegram group initial mode', {
      unrestricted: await dialog.getByRole('radio', { name: chats.modeUnrestricted }).isChecked(),
    });
    mark('telegram group unrestricted hint', {
      allDay: dialogText.includes(chats.modeUnrestrictedHint),
      globalGate: dialogText.includes(chats.modeUnrestrictedHintGlobalGate),
    });
    mark('open dialog chips', await chipTexts(dialog));
    const add = dialog.getByRole('button', { name: chats.keywordsAdd, exact: true });
    mark('add button geometry in desktop dialog', await buttonGeometry(add));
    await still(page, flow, '1-open');

    const input = dialog.getByPlaceholder(chats.keywordsPlaceholder);
    await input.fill('版本');
    await input.press('Enter');
    await pause(page, 220);
    await input.fill('发布');
    await add.click();
    await pause(page, 220);
    await input.fill('Wan');
    await input.press('Enter');
    await pause(page, 280);
    mark('chips after Enter, button, Enter', await chipTexts(dialog));

    const beforeInvalid = await editableChips(dialog).count();
    await input.press('Enter');
    await pause(page, 140);
    mark('empty Enter kept chip count', {
      before: beforeInvalid,
      after: await editableChips(dialog).count(),
    });
    await input.fill('   ');
    mark('spaces-only add button disabled', await add.isDisabled());
    await input.press('Enter');
    await pause(page, 140);
    mark('spaces Enter kept chip count and input', {
      before: beforeInvalid,
      after: await editableChips(dialog).count(),
      inputValue: await input.inputValue(),
    });
    await input.fill('版本');
    await input.press('Enter');
    await pause(page, 140);
    mark('exact duplicate 版本 kept chip count', {
      before: beforeInvalid,
      after: await editableChips(dialog).count(),
    });
    await input.fill('wan');
    await input.press('Enter');
    await pause(page, 140);
    mark('case duplicate wan kept chip count', {
      before: beforeInvalid,
      after: await editableChips(dialog).count(),
    });
    await still(page, flow, '2-added');

    await editableChips(dialog).filter({ hasText: '发布' }).getByRole('button').click();
    await pause(page, 280);
    await input.fill('待存');
    await pause(page, 150);
    mark('chips after removing 发布 and pending draft', {
      chips: await chipTexts(dialog),
      draft: await input.inputValue(),
    });
    await still(page, flow, '3-chip-removed');

    takeWrites();
    const saveRequestPromise = page.waitForRequest(
      (request) =>
        request.method() === 'PUT' && new URL(request.url()).pathname === '/api/chats/-100555000111/participation',
    );
    await dialog.getByRole('button', { name: text.common.save, exact: true }).click();
    const saveRequest = await saveRequestPromise;
    const saveBody = saveRequest.postDataJSON();
    mark('keyword-only save request body', saveBody);
    assert.deepStrictEqual(Object.keys(saveBody), ['trigger_keywords']);
    assert.deepStrictEqual(saveBody.trigger_keywords, ['版本', 'Wan', '待存']);
    await expect(dialog).toBeHidden();
    await pause(page, 650);
    mark('writes on save', takeWrites());
    mark('toasts after save', await toasts(page));
    mark('api after save', await apiState(page));
    mark('visible restart wording on page', await page.getByText(/需要重启|重启后生效/).count());
    await still(page, flow, '4-saved');

    const dialog2 = await openParticipation(page, '/chats', TG_GROUP);
    mark('reopened chips', await chipTexts(dialog2));
    mark('reopened inherited global tags', await readonlyTags(dialog2).allInnerTexts());
    await still(page, flow, '5-reopened');
    // Saving an untouched dialog closes it without sending a request.
    takeWrites();
    await dialog2.getByRole('button', { name: text.common.save, exact: true }).click();
    await expect(dialog2).toBeHidden();
    await pause(page, 400);
    const unchangedWrites = takeWrites();
    mark('writes on unchanged save', unchangedWrites);
    assert.deepStrictEqual(unchangedWrites, []);
    mark('unchanged save dialog hidden', await dialog2.isHidden());
    assert.strictEqual(await dialog2.isHidden(), true);
    const unchangedApi = await apiState(page);
    mark('api after unchanged save', unchangedApi);
    assert.deepStrictEqual(unchangedApi.telegramGroup.saved.trigger_keywords, ['版本', 'Wan', '待存']);

    const groupRow = chatsRow(page, TG_GROUP);
    const toggle = groupRow
      .getByRole('button', { name: text.layout.business.toggleRowDetails })
      .or(groupRow.getByRole('button', { name: chats.showSettings }));
    await toggle.first().click();
    await pause(page, 400);
    const detailsText = (await page.locator('[data-chat-details]').first().innerText()).replace(/\s+/g, ' ');
    mark('expanded details contains keywords', {
      版本: detailsText.includes('版本'),
      Wan: detailsText.includes('Wan'),
      待存: detailsText.includes('待存'),
      text: detailsText,
    });
    await still(page, flow, '6-expanded');
  },

  async 'tg-ask-only'(page) {
    const chats = text.pages.chats;
    const flow = 'tg-ask-only';

    const dialog = await openParticipation(page, '/chats', TG_GROUP);
    const dialogText = (await dialog.innerText()).replace(/\s+/g, ' ');
    mark('telegram group initial mode', {
      unrestricted: await dialog.getByRole('radio', { name: chats.modeUnrestricted }).isChecked(),
    });
    mark('telegram group unrestricted hint', {
      allDay: dialogText.includes(chats.modeUnrestrictedHint),
      globalGate: dialogText.includes(chats.modeUnrestrictedHintGlobalGate),
    });
    mark('initial api', await apiState(page));
    mark('initial chips', await chipTexts(dialog));
    await still(page, flow, '1-with-keywords');

    // Edit the chip list and leave a pending draft before switching to /ask only:
    // the save must keep both even though the editor is hidden in that mode.
    const input = dialog.getByPlaceholder(chats.keywordsPlaceholder);
    await input.fill('改动');
    await input.press('Enter');
    await pause(page, 220);
    await input.fill('草稿');
    await pause(page, 150);
    mark('edited before ask-only', {
      chips: await chipTexts(dialog),
      draft: await input.inputValue(),
    });
    await still(page, flow, '2-edited-before-ask');

    await dialog.getByRole('radio', { name: chats.modeAskOnly }).check();
    await pause(page, 400);
    mark('ask-only editor input count', await dialog.getByPlaceholder(chats.keywordsPlaceholder).count());
    mark('ask-only editable chips count', await editableChips(dialog).count());
    mark('ask-only readonly inherited tags', await readonlyTags(dialog).allInnerTexts());
    mark(
      'ask-only inactive hint',
      (await dialog.getByText(chats.keywordsInactive).count()) > 0
        ? await dialog.getByText(chats.keywordsInactive).innerText()
        : null,
    );
    await still(page, flow, '3-ask-only-hidden');

    takeWrites();
    await dialog.getByRole('button', { name: text.common.save, exact: true }).click();
    await expect(dialog).toBeHidden();
    await pause(page, 650);
    mark('writes on ask-only save', takeWrites());
    mark('toasts after ask-only save', await toasts(page));
    mark('api after ask-only save', await apiState(page));
    await still(page, flow, '4-saved');

    const dialog2 = await openParticipation(page, '/chats', TG_GROUP);
    mark('reopened ask-only checked', await dialog2.getByRole('radio', { name: chats.modeAskOnly }).isChecked());
    mark(
      'reopened ask-only hint visible',
      await dialog2
        .getByText(chats.keywordsInactive)
        .isVisible()
        .catch(() => false),
    );
    mark('reopened ask-only editor input count', await dialog2.getByPlaceholder(chats.keywordsPlaceholder).count());
    await still(page, flow, '5-reopened');

    await dialog2.getByRole('radio', { name: chats.modeUnrestricted }).check();
    await pause(page, 400);
    mark('after unrestricted chips preserved', await chipTexts(dialog2));
    while ((await editableChips(dialog2).count()) > 0) {
      await editableChips(dialog2).first().getByRole('button').click();
      await pause(page, 140);
    }
    await pause(page, 250);
    mark('after clearing chips', {
      chips: await chipTexts(dialog2),
      emptyVisible: await dialog2
        .getByText(chats.keywordsEmpty)
        .isVisible()
        .catch(() => false),
    });
    await still(page, flow, '6-cleared');

    takeWrites();
    await dialog2.getByRole('button', { name: text.common.save, exact: true }).click();
    await expect(dialog2).toBeHidden();
    await pause(page, 600);
    mark('writes on final clear', takeWrites());
    mark('toasts after final clear', await toasts(page));
    mark('api after final clear', await apiState(page));
    await still(page, flow, '7-final');
  },
};
