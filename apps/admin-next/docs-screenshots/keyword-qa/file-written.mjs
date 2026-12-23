/** Telegram file-written recovery flow: a committed apply failure with held or failing read-back. */
import {
  assert,
  chipTexts,
  clearFailNextConfigApply,
  connectionActionStatus,
  expect,
  failNextConfigApply,
  mark,
  patchResponse,
  pause,
  settled,
  still,
  takeWrites,
  text,
} from './kit.mjs';

export const flows = {
  async 'tg-file-written'(page) {
    const tg = text.pages.telegram;
    const form = text.connection;
    const flow = 'tg-file-written';
    let baseline = null;
    let writeAttempted = false;
    let releaseGate = () => {};
    try {
      await page.goto('/telegram');
      await expect(page.getByRole('main')).toBeVisible();
      await settled(page);
      const starting = await page.evaluate(async () => {
        const view = await (await fetch('/api/telegram')).json();
        return { keywords: view.trigger_keywords, botMessages: view.process_bot_messages };
      });
      assert.deepStrictEqual(
        starting.keywords.saved,
        starting.keywords.active,
        'tg-file-written requires saved and active trigger keywords to match',
      );
      assert.strictEqual(
        starting.botMessages.saved,
        starting.botMessages.active,
        'tg-file-written requires saved and active process_bot_messages to match',
      );
      baseline = { keywords: [...starting.keywords.saved], botMessages: starting.botMessages.saved };
      const panel = page.getByRole('region', { name: tg.triggerKeywordsTitle });
      await expect(panel).toBeVisible();
      await pause(page, 350);
      const input = panel.getByPlaceholder(tg.triggerKeywordsPlaceholder);
      const botSection = page.locator('[data-page-section="botMessages"]');
      const botSwitch = botSection.getByRole('switch');
      const save = page.getByRole('button', { name: form.save, exact: true });
      assert.deepStrictEqual(await chipTexts(panel), baseline.keywords);
      assert.strictEqual(await botSwitch.isChecked(), baseline.botMessages);
      await expect(connectionActionStatus(page)).toHaveText(form.unchanged);

      // Hold the read-back GET so the form stays locked until the explicit release.
      await input.fill('落盘词');
      await input.press('Enter');
      await botSwitch.click();
      const savedBot = await botSwitch.isChecked();
      await expect(page.getByRole('button', { name: form.save, exact: true })).toBeEnabled();
      await failNextConfigApply();
      takeWrites();
      const gate = new Promise((resolve) => {
        releaseGate = resolve;
      });
      let heldGets = 0;
      await page.route('**/api/telegram', async (route) => {
        if (route.request().method() === 'GET') {
          heldGets += 1;
          await gate;
        }
        await route.continue().catch(() => {});
      });
      writeAttempted = true;
      const failedWrite = await patchResponse(page, 'telegram', () => save.click());
      assert.strictEqual(failedWrite.status(), 409);
      const failedBody = await failedWrite.json();
      mark('file-written failure response', {
        status: failedWrite.status(),
        error: failedBody.error,
        file_written: failedBody.file_written,
        message: failedBody.message,
      });
      assert.strictEqual(failedBody.file_written, true);
      assert.ok(failedBody.message.includes('Connection settings were saved but not applied:'));
      await expect.poll(() => heldGets).toBeGreaterThan(0);
      await pause(page, 200);
      const pendingSave = page.locator('button[type="submit"][aria-describedby="connection-form-status"]');
      const locked = {
        inputDisabled: await input.isDisabled(),
        botDisabled: await botSwitch.isDisabled(),
        saveDisabled: await pendingSave.isDisabled(),
        discardDisabled: await page.getByRole('button', { name: form.discard, exact: true }).isDisabled(),
      };
      mark('controls while the recovery GET is held', locked);
      assert.deepStrictEqual(locked, {
        inputDisabled: true,
        botDisabled: true,
        saveDisabled: true,
        discardDisabled: true,
      });
      await still(page, flow, '1-recovery-held');
      releaseGate();
      const errorAlert = page.getByRole('alert').filter({ hasText: 'Connection settings were saved but not applied' });
      await expect(errorAlert).toBeVisible();
      await expect(connectionActionStatus(page)).toHaveText(form.unchanged);
      const expectedKeywords = [...baseline.keywords, '落盘词'];
      await expect.poll(async () => await chipTexts(panel)).toEqual(expectedKeywords);
      await expect(botSwitch).toBeChecked({ checked: savedBot });
      const activeValue = baseline.botMessages ? text.common.enabled : text.common.disabled;
      await expect(botSection.getByRole('status')).toHaveText(tg.bucketRunning.replace('{{value}}', activeValue));
      const afterFailure = await page.evaluate(async () => await (await fetch('/api/telegram')).json());
      mark('saved and active after the recovered failure', {
        saved: {
          keywords: afterFailure.trigger_keywords.saved,
          botMessages: afterFailure.process_bot_messages.saved,
        },
        active: {
          keywords: afterFailure.trigger_keywords.active,
          botMessages: afterFailure.process_bot_messages.active,
        },
      });
      assert.deepStrictEqual(afterFailure.trigger_keywords.saved, expectedKeywords);
      assert.deepStrictEqual(afterFailure.trigger_keywords.active, baseline.keywords);
      assert.strictEqual(afterFailure.process_bot_messages.saved, savedBot);
      assert.strictEqual(afterFailure.process_bot_messages.active, baseline.botMessages);
      await pause(page, 200);
      await still(page, flow, '2-recovered');

      // The following save uses the recovered baseline revision and applies the whole saved config.
      await input.fill('后续');
      await input.press('Enter');
      await pause(page, 200);
      const afterRecovery = await patchResponse(page, 'telegram', () => save.click());
      assert.strictEqual(afterRecovery.status(), 200);
      assert.deepStrictEqual(afterRecovery.request().postDataJSON(), {
        trigger_keywords: [...expectedKeywords, '后续'],
      });
      await expect(connectionActionStatus(page)).toHaveText(form.unchanged);
      const applied = await page.evaluate(async () => await (await fetch('/api/telegram')).json());
      assert.deepStrictEqual(applied.trigger_keywords.saved, [...expectedKeywords, '后续']);
      assert.deepStrictEqual(applied.trigger_keywords.active, [...expectedKeywords, '后续']);
      assert.strictEqual(applied.process_bot_messages.saved, savedBot);
      assert.strictEqual(applied.process_bot_messages.active, savedBot);
      await pause(page, 200);
      await still(page, flow, '3-next-save');

      // A failed read-back enters the explicit recovery-needed state; Reload loads the committed values.
      await page.unroute('**/api/telegram');
      await failNextConfigApply();
      await page.route('**/api/telegram', async (route) => {
        if (route.request().method() === 'GET') {
          await route.abort('failed');
          return;
        }
        await route.continue();
      });
      await input.fill('读回失败');
      await input.press('Enter');
      await pause(page, 200);
      writeAttempted = true;
      const unreadableWrite = await patchResponse(page, 'telegram', () => save.click());
      assert.strictEqual(unreadableWrite.status(), 409);
      assert.strictEqual((await unreadableWrite.json()).file_written, true);
      await expect(page.getByRole('alert').filter({ hasText: form.recoveryNeeded })).toHaveText(form.recoveryNeeded);
      const reloadButton = page.getByRole('button', { name: text.common.reload, exact: true });
      await expect(reloadButton).toBeEnabled();
      assert.strictEqual(await input.isDisabled(), true);
      assert.strictEqual(await botSwitch.isDisabled(), true);
      assert.strictEqual(await save.isDisabled(), true);
      await still(page, flow, '4-recovery-failed');
      // A failed Reload clears neither the draft nor the recovery explanation.
      await reloadButton.click();
      const reloadFailedAlert = page.getByRole('alert').filter({ hasText: form.reloadFailed.split('{{message}}')[0] });
      await expect(reloadFailedAlert).toContainText(form.recoveryNeeded);
      await expect(reloadFailedAlert).toContainText(form.reloadFailed.split('{{message}}')[0]);
      assert.strictEqual(await input.isDisabled(), true);
      assert.deepStrictEqual(await chipTexts(panel), [...expectedKeywords, '后续', '读回失败']);
      await expect(reloadButton).toBeEnabled();
      await page.unroute('**/api/telegram');
      await reloadButton.click();
      await expect(
        page.getByRole('alert').filter({ hasText: 'Connection settings were saved but not applied' }),
      ).toBeVisible();
      await expect(connectionActionStatus(page)).toHaveText(form.unchanged);
      await expect.poll(async () => await chipTexts(panel)).toEqual([...expectedKeywords, '后续', '读回失败']);
      const afterReload = await page.evaluate(async () => await (await fetch('/api/telegram')).json());
      assert.deepStrictEqual(afterReload.trigger_keywords.saved, [...expectedKeywords, '后续', '读回失败']);
      assert.deepStrictEqual(afterReload.trigger_keywords.active, [...expectedKeywords, '后续']);
      await pause(page, 200);
      await still(page, flow, '5-reloaded');
    } finally {
      releaseGate();
      await page.unroute('**/api/telegram').catch(() => {});
      await clearFailNextConfigApply();
      if (baseline !== null && writeAttempted) {
        const cleanup = await page.evaluate(
          async ({ keywords, bot }) => {
            const view = await (await fetch('/api/telegram')).json();
            const response = await fetch('/api/telegram', {
              method: 'PATCH',
              headers: { 'content-type': 'application/json', 'if-match': view.revision },
              body: JSON.stringify({ trigger_keywords: keywords, process_bot_messages: bot }),
            });
            const after = await (await fetch('/api/telegram')).json();
            return {
              status: response.status,
              saved: { keywords: after.trigger_keywords.saved, botMessages: after.process_bot_messages.saved },
              active: { keywords: after.trigger_keywords.active, botMessages: after.process_bot_messages.active },
            };
          },
          { keywords: baseline.keywords, bot: baseline.botMessages },
        );
        mark('file-written flow cleanup', cleanup);
        assert.strictEqual(cleanup.status, 200);
        assert.deepStrictEqual(cleanup.saved, baseline);
        assert.deepStrictEqual(cleanup.active, baseline);
      }
    }
  },
};
