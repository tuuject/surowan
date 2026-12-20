/** Discord global panel and seeded channel dialogue flows for trigger keywords. */
import {
  apiState,
  assert,
  buttonGeometry,
  chipTexts,
  closeDialog,
  connectionActionStatus,
  DISCORD_GENERAL,
  editableChips,
  expect,
  mark,
  openParticipation,
  patchResponse,
  pause,
  readonlyTags,
  settled,
  still,
  takeWrites,
  text,
  toasts,
} from './kit.mjs';

const DISCORD_RELEASES = '1122334455667788991';

export const flows = {
  async 'discord-keywords'(page) {
    // The global panel reuses the Telegram page copy keys for both hosts.
    const tg = text.pages.telegram;
    const chats = text.pages.chats;
    const form = text.connection;
    const flow = 'discord-keywords';

    await page.goto('/discord');
    await expect(page.getByRole('main')).toBeVisible();
    await settled(page);
    const panel = page.getByRole('region', { name: tg.triggerKeywordsTitle });
    await expect(panel).toBeVisible();
    await pause(page, 350);
    const description = await panel.locator('p').first().innerText();
    mark('discord panel description', description);
    const descriptionChecks = {
      hasDiscordOnly: description.includes('仅 @机器人 唤起的频道'),
      hasAskOnly: description.includes('仅 /ask'),
      hasCaption: description.includes('caption'),
    };
    mark('discord panel description checks', descriptionChecks);
    assert.deepStrictEqual(descriptionChecks, { hasDiscordOnly: true, hasAskOnly: false, hasCaption: false });
    const input = panel.getByPlaceholder(tg.triggerKeywordsPlaceholder);
    const add = panel.getByRole('button', { name: tg.triggerKeywordsAdd, exact: true });

    mark('discord panel initial chips', await chipTexts(panel));
    mark('add button geometry on /discord desktop', await buttonGeometry(add));
    await panel.scrollIntoViewIfNeeded();
    await pause(page, 150);
    await still(page, flow, '1-global-panel');

    await input.fill('公告');
    await input.press('Enter');
    await pause(page, 200);
    await input.fill('更新');
    await add.click();
    await pause(page, 250);
    await editableChips(panel).filter({ hasText: '更新' }).getByRole('button').click();
    await pause(page, 250);
    mark('global chips before save', await chipTexts(panel));
    takeWrites();
    const globalSaved = await patchResponse(page, 'discord', () =>
      page.getByRole('button', { name: form.save, exact: true }).click(),
    );
    assert.strictEqual(globalSaved.status(), 200);
    await expect(connectionActionStatus(page)).toHaveText(form.unchanged);
    await pause(page, 500);
    mark('discord global writes on save', takeWrites());
    mark('discord global toasts', await toasts(page));
    const afterGlobalSave = await apiState(page);
    mark('api after discord global save', afterGlobalSave);
    assert.deepStrictEqual(afterGlobalSave.discordKeywords.saved, ['公告']);
    assert.deepStrictEqual(afterGlobalSave.discordKeywords.active, ['公告']);
    await page.getByRole('region', { name: tg.triggerKeywordsTitle }).scrollIntoViewIfNeeded();
    await pause(page, 120);
    await still(page, flow, '2-global-saved');

    await page.reload();
    await expect(page.getByRole('main')).toBeVisible();
    await settled(page);
    await expect(connectionActionStatus(page)).toHaveText(form.unchanged);
    await pause(page, 350);
    const panelReloaded = page.getByRole('region', { name: tg.triggerKeywordsTitle });
    mark('discord global chips after reload', await chipTexts(panelReloaded));
    assert.deepStrictEqual(await chipTexts(panelReloaded), ['公告']);
    await panelReloaded.scrollIntoViewIfNeeded();
    await pause(page, 120);
    await still(page, flow, '3-global-reloaded');

    // A channel without its own participation follows the seeded global gate
    // (`attention_window_seconds: 120`) while its own mode stays unrestricted.
    const releasesDialog = await openParticipation(page, '/chats?host=discord', DISCORD_RELEASES);
    const releasesText = (await releasesDialog.innerText()).replace(/\s+/g, ' ');
    const releasesInitialMode = {
      unrestricted: await releasesDialog.getByRole('radio', { name: chats.modeUnrestricted }).isChecked(),
      none: await releasesDialog.getByRole('radio', { name: chats.modeNone }).isChecked(),
    };
    mark('discord releases initial mode', releasesInitialMode);
    assert.deepStrictEqual(releasesInitialMode, { unrestricted: true, none: false });
    const releasesHint = {
      globalGate: releasesText.includes(chats.modeUnrestrictedHintGlobalGate),
      allDay: releasesText.includes(chats.modeUnrestrictedHint),
    };
    mark('discord releases unrestricted hint', releasesHint);
    assert.deepStrictEqual(releasesHint, { globalGate: true, allDay: false });
    await still(page, flow, '4-releases-initial');
    takeWrites();
    await releasesDialog.getByRole('button', { name: text.common.save, exact: true }).click();
    await expect(releasesDialog).toBeHidden();
    await pause(page, 600);
    const releasesWrites = takeWrites();
    mark('writes on releases unrestricted save', releasesWrites);
    assert.deepStrictEqual(releasesWrites, []);
    mark('toasts after releases apply', await toasts(page));
    const releasesReopened = await openParticipation(page, '/chats?host=discord', DISCORD_RELEASES);
    const releasesReopenedText = (await releasesReopened.innerText()).replace(/\s+/g, ' ');
    const releasesReopenedMode = {
      unrestricted: await releasesReopened.getByRole('radio', { name: chats.modeUnrestricted }).isChecked(),
      none: await releasesReopened.getByRole('radio', { name: chats.modeNone }).isChecked(),
    };
    mark('discord releases reopened mode', releasesReopenedMode);
    assert.deepStrictEqual(releasesReopenedMode, { unrestricted: true, none: false });
    const releasesReopenedHint = {
      globalGate: releasesReopenedText.includes(chats.modeUnrestrictedHintGlobalGate),
      allDay: releasesReopenedText.includes(chats.modeUnrestrictedHint),
    };
    mark('discord releases reopened hint', releasesReopenedHint);
    assert.deepStrictEqual(releasesReopenedHint, { globalGate: true, allDay: false });
    await still(page, flow, '5-releases-reopened');
    await closeDialog(page, releasesReopened);

    const dialog = await openParticipation(page, '/chats?host=discord', DISCORD_GENERAL);
    mark('channel initial at-only checked', await dialog.getByRole('radio', { name: chats.modeAtOnly }).isChecked());
    mark('channel initial editor input count', await dialog.getByPlaceholder(chats.keywordsPlaceholder).count());
    mark(
      'channel initial inactive hint',
      (await dialog.getByText(chats.keywordsInactive).count()) > 0
        ? await dialog.getByText(chats.keywordsInactive).innerText()
        : null,
    );
    mark('channel at-only keyword section tag count', await readonlyTags(dialog).allInnerTexts());
    await still(page, flow, '6-at-only-initial');

    await dialog.getByRole('radio', { name: chats.modeUnrestricted }).check();
    await pause(page, 400);
    const unrestrictedText = (await dialog.innerText()).replace(/\s+/g, ' ');
    mark('channel unrestricted checked', await dialog.getByRole('radio', { name: chats.modeUnrestricted }).isChecked());
    mark('channel unrestricted hint globalGate', unrestrictedText.includes(chats.modeUnrestrictedHintGlobalGate));
    mark('channel unrestricted inherited global tags', await readonlyTags(dialog).allInnerTexts());
    mark(
      'discord dialog add button geometry',
      await buttonGeometry(dialog.getByRole('button', { name: chats.keywordsAdd, exact: true })),
    );
    const keywordInput = dialog.getByPlaceholder(chats.keywordsPlaceholder);
    await keywordInput.fill('版本');
    await keywordInput.press('Enter');
    await pause(page, 200);
    await keywordInput.fill('报告');
    await dialog.getByRole('button', { name: chats.keywordsAdd, exact: true }).click();
    await pause(page, 200);
    await editableChips(dialog).filter({ hasText: '报告' }).getByRole('button').click();
    await pause(page, 250);
    mark('channel chips before save', await chipTexts(dialog));
    await still(page, flow, '7-channel-edited');
    takeWrites();
    await dialog.getByRole('button', { name: text.common.save, exact: true }).click();
    await expect(dialog).toBeHidden();
    await pause(page, 600);
    mark('channel writes on save', takeWrites());
    mark('channel toasts', await toasts(page));
    mark('api after channel save', await apiState(page));
    await still(page, flow, '8-channel-saved');

    const dialog2 = await openParticipation(page, '/chats?host=discord', DISCORD_GENERAL);
    const reopenedDialogText = (await dialog2.innerText()).replace(/\s+/g, ' ');
    const reopenedChannelMode = {
      unrestricted: await dialog2.getByRole('radio', { name: chats.modeUnrestricted }).isChecked(),
      none: await dialog2.getByRole('radio', { name: chats.modeNone }).isChecked(),
    };
    mark('reopened channel mode', reopenedChannelMode);
    assert.deepStrictEqual(reopenedChannelMode, { unrestricted: true, none: false });
    const reopenedHint = reopenedDialogText.includes(chats.modeUnrestrictedHintGlobalGate);
    mark('reopened channel hint globalGate', reopenedHint);
    assert.strictEqual(reopenedHint, true);
    mark('reopened channel editor input count', await dialog2.getByPlaceholder(chats.keywordsPlaceholder).count());
    mark('reopened channel chips', await chipTexts(dialog2));
    assert.deepStrictEqual(await chipTexts(dialog2), ['版本']);
    await still(page, flow, '9-channel-reopened');

    await dialog2.getByRole('radio', { name: chats.modeAtOnly }).check();
    await pause(page, 400);
    mark('at-only after switch input count', await dialog2.getByPlaceholder(chats.keywordsPlaceholder).count());
    mark(
      'at-only after switch inactive hint',
      (await dialog2.getByText(chats.keywordsInactive).count()) > 0
        ? await dialog2.getByText(chats.keywordsInactive).innerText()
        : null,
    );
    mark('at-only after switch readonly inherited tags', await readonlyTags(dialog2).allInnerTexts());
    await still(page, flow, '10-at-only-hidden');
    takeWrites();
    await dialog2.getByRole('button', { name: text.common.save, exact: true }).click();
    await expect(dialog2).toBeHidden();
    await pause(page, 600);
    mark('writes on at-only save', takeWrites());
    mark('toasts on at-only save', await toasts(page));
    mark('api after at-only save', await apiState(page));

    const dialog3 = await openParticipation(page, '/chats?host=discord', DISCORD_GENERAL);
    mark('reopened at-only checked', await dialog3.getByRole('radio', { name: chats.modeAtOnly }).isChecked());
    mark('reopened at-only editor input count', await dialog3.getByPlaceholder(chats.keywordsPlaceholder).count());
    await still(page, flow, '11-at-only-reopened');
    await dialog3.getByRole('radio', { name: chats.modeUnrestricted }).check();
    await pause(page, 350);
    mark('unrestricted chips before clearing', await chipTexts(dialog3));
    while ((await editableChips(dialog3).count()) > 0) {
      await editableChips(dialog3).first().getByRole('button').click();
      await pause(page, 140);
    }
    await pause(page, 200);
    await dialog3.getByRole('button', { name: text.common.save, exact: true }).click();
    await expect(dialog3).toBeHidden();
    await pause(page, 550);
    mark('api after clearing channel keywords', await apiState(page));

    const dialog4 = await openParticipation(page, '/chats?host=discord', DISCORD_GENERAL);
    await dialog4.getByRole('radio', { name: chats.modeAtOnly }).check();
    await dialog4.getByRole('button', { name: text.common.save, exact: true }).click();
    await expect(dialog4).toBeHidden();
    await pause(page, 550);
    mark('api after restoring seeded at-only mode', await apiState(page));
    await still(page, flow, '12-channel-restored');

    await page.goto('/discord');
    await expect(page.getByRole('main')).toBeVisible();
    await settled(page);
    const panelFinal = page.getByRole('region', { name: tg.triggerKeywordsTitle });
    while ((await editableChips(panelFinal).count()) > 0) {
      await editableChips(panelFinal).first().getByRole('button').click();
      await pause(page, 140);
    }
    await pause(page, 200);
    takeWrites();
    const globalCleared = await patchResponse(page, 'discord', () =>
      page.getByRole('button', { name: form.save, exact: true }).click(),
    );
    assert.strictEqual(globalCleared.status(), 200);
    await expect(connectionActionStatus(page)).toHaveText(form.unchanged);
    await pause(page, 400);
    mark('discord global clear writes', takeWrites());
    mark('discord global clear toasts', await toasts(page));
    const afterClear = await apiState(page);
    mark('api after clearing discord global', afterClear);
    assert.deepStrictEqual(afterClear.discordKeywords.saved, []);
    assert.deepStrictEqual(afterClear.discordKeywords.active, []);
    await panelFinal.scrollIntoViewIfNeeded();
    await pause(page, 120);
    await still(page, flow, '13-global-cleared');
  },
};
