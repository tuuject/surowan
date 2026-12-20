/** Telegram page global trigger-keyword panel flow: save, discard, case duplicates and conflicts. */
import {
  apiState,
  assert,
  buttonGeometry,
  chipTexts,
  closeDialog,
  connectionActionStatus,
  editableChips,
  expect,
  mark,
  openParticipation,
  patchResponse,
  pause,
  readonlyTags,
  settled,
  still,
  TG_GROUP,
  takeWrites,
  text,
  toasts,
} from './kit.mjs';

export const flows = {
  async 'tg-global-keywords'(page) {
    const tg = text.pages.telegram;
    const chats = text.pages.chats;
    const form = text.connection;
    const flow = 'tg-global-keywords';

    await page.goto('/telegram');
    await expect(page.getByRole('main')).toBeVisible();
    await settled(page);
    const panel = page.getByRole('region', { name: tg.triggerKeywordsTitle });
    await expect(panel).toBeVisible();
    await pause(page, 350);
    const input = panel.getByPlaceholder(tg.triggerKeywordsPlaceholder);
    const add = panel.getByRole('button', { name: tg.triggerKeywordsAdd, exact: true });
    const save = page.getByRole('button', { name: form.save, exact: true });
    const discard = page.getByRole('button', { name: form.discard, exact: true });
    const actionStatus = () => connectionActionStatus(page).innerText();

    mark('panel description', await panel.locator('p').first().innerText());
    mark('panel initial chips', await chipTexts(panel));
    mark('add button geometry on /telegram desktop', await buttonGeometry(add));
    await panel.scrollIntoViewIfNeeded();
    await pause(page, 150);
    await still(page, flow, '1-panel');

    await input.fill('发布');
    await input.press('Enter');
    await pause(page, 180);
    await input.fill('更新');
    await add.click();
    await pause(page, 250);
    mark('chips after adding 发布 + 更新', await chipTexts(panel));
    mark('status after adding', await actionStatus());
    await panel.scrollIntoViewIfNeeded();
    await pause(page, 120);
    await still(page, flow, '2-added');

    takeWrites();
    await discard.click();
    await pause(page, 350);
    mark('writes on discard', takeWrites());
    mark('chips after discard', await chipTexts(panel));
    mark('status after discard', await actionStatus());
    await panel.scrollIntoViewIfNeeded();
    await pause(page, 120);
    await still(page, flow, '3-discarded');

    // A pending input alone marks the form dirty, enables discard and is cleared by it.
    await input.fill('草稿');
    await pause(page, 180);
    mark('draft-only state', {
      chips: await chipTexts(panel),
      draft: await input.inputValue(),
      discardEnabled: await discard.isEnabled(),
      saveEnabled: await save.isEnabled(),
      status: await actionStatus(),
    });
    await panel.scrollIntoViewIfNeeded();
    await pause(page, 120);
    await still(page, flow, '4-draft-only');
    takeWrites();
    await discard.click();
    await pause(page, 300);
    mark('writes on draft-only discard', takeWrites());
    mark('draft-only discard result', {
      chips: await chipTexts(panel),
      draft: await input.inputValue(),
      discardEnabled: await discard.isEnabled(),
    });

    // Saving Wake with a pending UP input persists both.
    await input.fill('Wake');
    await input.press('Enter');
    await pause(page, 180);
    await input.fill('UP');
    await pause(page, 120);
    mark('before save with pending draft', {
      chips: await chipTexts(panel),
      draft: await input.inputValue(),
    });
    takeWrites();
    const savedResponse = await patchResponse(page, 'telegram', () => save.click());
    assert.strictEqual(savedResponse.status(), 200);
    await expect(connectionActionStatus(page)).toHaveText(form.unchanged);
    await pause(page, 500);
    mark('writes on save', takeWrites());
    mark('toasts after save', await toasts(page));
    const afterSave = await apiState(page);
    mark('api after save', afterSave);
    assert.deepStrictEqual(afterSave.telegramKeywords.saved, ['Wake', 'UP']);
    assert.deepStrictEqual(afterSave.telegramKeywords.active, ['Wake', 'UP']);
    mark('visible restart wording on page', await page.getByText(/需要重启|重启后生效/).count());
    mark('after save chips and draft', {
      chips: await chipTexts(panel),
      draft: await input.inputValue(),
    });
    await panel.scrollIntoViewIfNeeded();
    await pause(page, 120);
    await still(page, flow, '5-saved');

    // A case-insensitive duplicate of a saved keyword is not a modification.
    await input.fill('wake');
    await pause(page, 250);
    const caseState = {
      chips: await chipTexts(panel),
      draft: await input.inputValue(),
      saveDisabled: await save.isDisabled(),
      discardEnabled: await discard.isEnabled(),
      status: await actionStatus(),
    };
    mark('saved Wake with input wake', caseState);
    assert.strictEqual(caseState.saveDisabled, true);
    assert.strictEqual(caseState.discardEnabled, true);
    await still(page, flow, '6-case-duplicate');
    takeWrites();
    await discard.click();
    await pause(page, 350);
    const caseDiscard = {
      writes: takeWrites(),
      chips: await chipTexts(panel),
      draft: await input.inputValue(),
      saveDisabled: await save.isDisabled(),
      discardEnabled: await discard.isEnabled(),
    };
    mark('after case-duplicate discard', caseDiscard);
    assert.deepStrictEqual(caseDiscard.writes, []);
    assert.deepStrictEqual(caseDiscard.chips, ['Wake', 'UP']);
    assert.strictEqual(caseDiscard.draft, '');
    assert.strictEqual(caseDiscard.saveDisabled, true);
    assert.strictEqual(caseDiscard.discardEnabled, false);

    // Another editor saves a different list while this page holds a draft.
    await input.fill('A草稿');
    await input.press('Enter');
    await pause(page, 250);
    mark('conflict draft chips', await chipTexts(panel));
    await panel.scrollIntoViewIfNeeded();
    await pause(page, 120);
    await still(page, flow, '7-conflict-draft');
    const externalSave = await page.evaluate(async () => {
      const view = await (await fetch('/api/telegram')).json();
      const response = await fetch('/api/telegram/trigger-keywords', {
        method: 'PUT',
        headers: { 'content-type': 'application/json', 'if-match': view.revision },
        body: JSON.stringify({ trigger_keywords: ['B保存'] }),
      });
      return { status: response.status, savedBefore: view.trigger_keywords.saved };
    });
    mark('external save from another editor', externalSave);
    assert.strictEqual(externalSave.status, 200);

    const deadline = Date.now() + 15_000;
    let polled = null;
    while (polled === null && Date.now() < deadline) {
      const response = await page.waitForResponse(
        (candidate) => candidate.request().method() === 'GET' && new URL(candidate.url()).pathname === '/api/telegram',
        { timeout: Math.max(1_000, deadline - Date.now()) },
      );
      const body = await response.json().catch(() => null);
      if (JSON.stringify(body?.trigger_keywords?.saved) === JSON.stringify(['B保存'])) {
        polled = { status: response.status(), saved: body.trigger_keywords.saved };
      }
    }
    mark('page A poll refreshed with external list', polled);
    assert.ok(polled !== null, 'page A did not poll the externally saved list');
    await pause(page, 300);
    mark('page A chips after poll (draft kept)', await chipTexts(panel));
    assert.deepStrictEqual(await chipTexts(panel), ['Wake', 'UP', 'A草稿']);

    takeWrites();
    const conflictResponse = await patchResponse(page, 'telegram', () => save.click());
    mark('conflict response status', conflictResponse.status());
    assert.strictEqual(conflictResponse.status(), 409);
    await pause(page, 650);
    const conflictAlert = page.getByRole('alert').filter({ hasText: form.conflict });
    await expect(conflictAlert).toHaveText(form.conflict);
    const alerts = await conflictAlert.allInnerTexts();
    mark('conflict alert', alerts);
    mark('chips after conflict (draft retained)', await chipTexts(panel));
    assert.deepStrictEqual(await chipTexts(panel), ['Wake', 'UP', 'A草稿']);
    const afterConflict = await apiState(page);
    mark('api after conflict (server keeps other list)', afterConflict);
    assert.deepStrictEqual(afterConflict.telegramKeywords.saved, ['B保存']);
    assert.deepStrictEqual(afterConflict.telegramKeywords.active, ['B保存']);
    await panel.scrollIntoViewIfNeeded();
    await pause(page, 120);
    await still(page, flow, '8-conflict');

    takeWrites();
    await discard.click();
    await pause(page, 550);
    const afterDiscard = {
      writes: takeWrites(),
      chips: await chipTexts(panel),
      draft: await input.inputValue(),
      alerts: await page.locator('form [role="alert"]').allInnerTexts(),
      saveDisabled: await save.isDisabled(),
      discardDisabled: await discard.isDisabled(),
    };
    mark('after conflict discard', afterDiscard);
    assert.deepStrictEqual(afterDiscard.writes, []);
    assert.deepStrictEqual(afterDiscard.chips, ['B保存']);
    assert.strictEqual(afterDiscard.draft, '');
    assert.deepStrictEqual(afterDiscard.alerts, []);
    await expect(conflictAlert).toHaveCount(0);
    await panel.scrollIntoViewIfNeeded();
    await pause(page, 120);
    await still(page, flow, '9-conflict-discarded');

    const dialog = await openParticipation(page, '/chats', TG_GROUP);
    const inherited = await readonlyTags(dialog).allInnerTexts();
    mark('inherited global tags in dialog', inherited);
    assert.deepStrictEqual(inherited, ['B保存']);
    mark('dialog inherited heading visible', await dialog.getByText(chats.keywordsInherited).isVisible());
    await still(page, flow, '10-inherited');
    await closeDialog(page, dialog);

    await page.goto('/telegram');
    await expect(page.getByRole('main')).toBeVisible();
    await settled(page);
    const panel2 = page.getByRole('region', { name: tg.triggerKeywordsTitle });
    mark('chips before clearing server list', await chipTexts(panel2));
    assert.deepStrictEqual(await chipTexts(panel2), ['B保存']);
    while ((await editableChips(panel2).count()) > 0) {
      await editableChips(panel2).first().getByRole('button').click();
      await pause(page, 140);
    }
    await pause(page, 250);
    mark('chips after clearing', await chipTexts(panel2));
    takeWrites();
    const clearSaved = await patchResponse(page, 'telegram', () =>
      page.getByRole('button', { name: form.save, exact: true }).click(),
    );
    assert.strictEqual(clearSaved.status(), 200);
    await expect(connectionActionStatus(page)).toHaveText(form.unchanged);
    await pause(page, 500);
    mark('writes on clear save', takeWrites());
    mark('toasts after clear save', await toasts(page));
    const cleared = await apiState(page);
    mark('api after clear', cleared);
    assert.deepStrictEqual(cleared.telegramKeywords.saved, []);
    assert.deepStrictEqual(cleared.telegramKeywords.active, []);
    await panel2.scrollIntoViewIfNeeded();
    await pause(page, 120);
    await still(page, flow, '11-cleared');

    // A slow post-409 refresh: Discard waits for the latest snapshot instead of resetting to the stale view.
    await input.fill('慢草稿');
    await input.press('Enter');
    await pause(page, 250);
    const slowExternal = await page.evaluate(async () => {
      const view = await (await fetch('/api/telegram')).json();
      const response = await fetch('/api/telegram/trigger-keywords', {
        method: 'PUT',
        headers: { 'content-type': 'application/json', 'if-match': view.revision },
        body: JSON.stringify({ trigger_keywords: ['E保存'] }),
      });
      return response.status;
    });
    assert.strictEqual(slowExternal, 200);
    let release;
    const gate = new Promise((resolve) => {
      release = resolve;
    });
    let heldGets = 0;
    await page.route('**/api/telegram', async (route) => {
      if (route.request().method() === 'GET') {
        heldGets += 1;
        await gate;
      }
      await route.continue();
    });
    try {
      const slowConflict = await patchResponse(page, 'telegram', () => save.click());
      assert.strictEqual(slowConflict.status(), 409);
      const slowAlert = page.getByRole('alert').filter({ hasText: form.conflict });
      await expect(slowAlert).toHaveText(form.conflict);
      await expect.poll(() => heldGets).toBeGreaterThan(0);
      await pause(page, 200);
      const heldBeforeDiscard = heldGets;
      await discard.click();
      await expect.poll(() => heldGets).toBeGreaterThan(heldBeforeDiscard);
      await expect(discard).toBeDisabled();
      await pause(page, 250);
      assert.deepStrictEqual(await chipTexts(panel), ['慢草稿']);
      await expect(slowAlert).toHaveText(form.conflict);
      release();
      await expect.poll(async () => await chipTexts(panel)).toEqual(['E保存']);
      await expect(slowAlert).toHaveCount(0);
      await expect(connectionActionStatus(page)).toHaveText(form.unchanged);
      await pause(page, 200);
      await still(page, flow, '12-slow-conflict-discarded');
      // The discarded draft adopts the refreshed revision, so a following edit saves cleanly.
      await input.fill('后续');
      await input.press('Enter');
      await pause(page, 200);
      const afterReload = await patchResponse(page, 'telegram', () => save.click());
      assert.strictEqual(afterReload.status(), 200);
      assert.deepStrictEqual(afterReload.request().postDataJSON(), { trigger_keywords: ['E保存', '后续'] });
      await expect(connectionActionStatus(page)).toHaveText(form.unchanged);
      const updated = await apiState(page);
      assert.deepStrictEqual(updated.telegramKeywords.saved, ['E保存', '后续']);
      assert.deepStrictEqual(updated.telegramKeywords.active, ['E保存', '后续']);
      await pause(page, 200);
      await still(page, flow, '13-revision-updated');
    } finally {
      release();
      await page.unroute('**/api/telegram');
    }
  },
};
