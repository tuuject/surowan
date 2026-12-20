/** The connection page: saving and clearing the token, every connection state, the bucket timing. */
import { randomUUID } from 'node:crypto';
import {
  connectionActionStatus,
  expect,
  hook,
  observe,
  panelCall,
  patchResponse,
  pause,
  restoreSeededConnection,
  still,
  takeWrites,
  text,
  toasts,
} from './kit.mjs';

/** Letters, 301, a ceiling below the window, discard, a valid save and a reload. */
async function bucketTiming(page) {
  const copy = text.pages.telegram;
  const form = text.connection;
  await hook('discord-connection', { status: 'connected' });
  await page.goto('/discord');
  await expect(page.getByRole('heading', { name: text.pages.discord.title })).toBeVisible();
  const window = page.getByLabel(copy.bucketFields.window.label);
  const max = page.getByLabel(copy.bucketFields.max.label);
  const bump = page.getByLabel(copy.bucketFields.bump.label);
  const save = page.getByRole('button', { name: form.save, exact: true });
  const discard = page.getByRole('button', { name: form.discard, exact: true });
  await window.scrollIntoViewIfNeeded();
  await pause(page);
  await still(page, 'bucket-timing', '1-start');
  const fill = async (values) => {
    await window.fill(values[0]);
    await max.fill(values[1]);
    await bump.fill(values[2]);
    await pause(page, 500);
  };
  await fill(['abc', '60', '5']);
  observe('letters: save disabled', await save.isDisabled());
  await still(page, 'bucket-timing', '2-letters');
  await fill(['15', '301', '5']);
  observe('301: save disabled', await save.isDisabled());
  await still(page, 'bucket-timing', '3-301');
  await fill(['30', '20', '5']);
  observe('max below min: save disabled', await save.isDisabled());
  await still(page, 'bucket-timing', '4-max-below-min');
  await discard.click();
  await pause(page, 500);
  observe('after discard', [await window.inputValue(), await max.inputValue(), await bump.inputValue()]);
  await still(page, 'bucket-timing', '5-discarded');
  await fill(['20', '90', '3']);
  takeWrites();
  const saved = await patchResponse(page, 'discord', () => save.click());
  expect(saved.status()).toBe(200);
  await expect(connectionActionStatus(page)).toHaveText(form.unchanged);
  await pause(page, 500);
  observe('writes after a valid save', takeWrites());
  observe('toasts after a valid save', await toasts(page));
  await still(page, 'bucket-timing', '6-saved');
  await page.reload();
  await window.scrollIntoViewIfNeeded();
  await pause(page);
  observe('after a reload', [await window.inputValue(), await max.inputValue(), await bump.inputValue()]);
  await still(page, 'bucket-timing', '7-reloaded');
  // Put the seeded timing back.
  await fill(['15', '60', '5']);
  const restored = await patchResponse(page, 'discord', () => save.click());
  expect(restored.status()).toBe(200);
  await pause(page, 500);
  await still(page, 'bucket-timing', '8-restored');
}

export const flows = {
  async token(page) {
    const copy = text.pages.discord;
    const form = text.connection;
    await hook('discord-connection', { status: 'connected' });
    try {
      await page.goto('/discord');
      await expect(page.getByRole('heading', { name: copy.title })).toBeVisible();
      await still(page, 'token', '1-before');
      // A new key: the value goes to the keychain and only its name stays in the file.
      const token = page.locator('#discord-token');
      await token.fill('MTIzNDU2Nzg5MDEyMzQ1Njc4.Gabcde.not-a-real-token-value');
      await pause(page);
      await still(page, 'token', '2-filled');
      const savedResponse = await patchResponse(page, 'discord', () =>
        page.getByRole('button', { name: form.save, exact: true }).click(),
      );
      expect(savedResponse.status()).toBe(200);
      const savedBody = await savedResponse.json();
      expect(savedBody.token_configured).toBe(true);
      expect(savedBody.token_source).toMatchObject({ kind: 'entry', name: expect.stringMatching(/^discord(?:-|$)/) });
      expect(savedBody.token_source.name).not.toBe('e2e-discord');
      await expect(connectionActionStatus(page)).toHaveText(form.unchanged);
      await pause(page, 700);
      await still(page, 'token', '3-saved');
      // Clearing is a draft: the notice explains it, and saving opens the confirmation.
      await page.getByRole('button', { name: copy.clear, exact: true }).click();
      await expect(page.getByText(form.token.removePlanned, { exact: true })).toBeVisible();
      await pause(page);
      await still(page, 'token', '4-clear-draft');
      await page.getByRole('button', { name: form.save, exact: true }).click();
      await expect(page.getByRole('alertdialog')).toBeVisible();
      await pause(page);
      await still(page, 'token', '5-clear-dialog');
      const clearedResponse = await patchResponse(page, 'discord', () =>
        page.getByRole('button', { name: copy.clearConfirm, exact: true }).click(),
      );
      expect(clearedResponse.status()).toBe(200);
      expect((await clearedResponse.json()).token_configured).toBe(false);
      await expect(page.getByRole('alertdialog')).toBeHidden();
      await expect(page.getByText(copy.tokenMissing, { exact: true })).toBeVisible();
      await expect(connectionActionStatus(page)).toHaveText(form.unchanged);
      await pause(page, 700);
      // Once there is no token, the clear action is not offered.
      await expect(page.getByRole('button', { name: copy.clear, exact: true })).toHaveCount(0);
      await still(page, 'token', '6-cleared');
    } finally {
      await restoreSeededConnection(page);
    }
  },

  async statuses(page) {
    const states = [
      ['disabled', { status: 'disabled' }],
      ['connected', { status: 'connected' }],
      ['network-error', { status: 'network_error' }],
      ['unauthorized', { status: 'config_error', reason: 'unauthorized' }],
      ['token-unreadable', { status: 'config_error', reason: 'token_unreadable' }],
      ['intent-missing', { status: 'config_error', reason: 'intent_missing' }],
      ['gateway-refused', { status: 'config_error', reason: 'gateway_refused' }],
    ];
    for (const [name, body] of states) {
      await hook('discord-connection', body);
      await page.goto('/discord');
      await expect(page.getByRole('heading', { name: text.pages.discord.title })).toBeVisible();
      await pause(page, 500);
      await still(page, 'statuses', name);
      // The same state reaches the warnings page and the overview card.
      if (body.status === 'network_error' || body.status === 'config_error') {
        await page.goto('/warnings');
        await expect(page.getByRole('main')).toBeVisible();
        await pause(page, 500);
        await still(page, 'statuses', `${name}-warning`);
      }
    }
    await hook('discord-connection', { status: 'connected' });
  },

  async 'token-edge'(page) {
    const copy = text.pages.discord;
    const form = text.connection;
    await hook('discord-connection', { status: 'connected' });
    try {
      await page.goto('/discord');
      await expect(page.getByRole('heading', { name: copy.title })).toBeVisible();
      const token = page.locator('#discord-token');
      const name = page.locator('#discord-token-name');
      const max = page.getByLabel(text.pages.telegram.bucketFields.max.label);
      const save = page.getByRole('button', { name: form.save, exact: true });
      await still(page, 'token-edge', '1-start');
      // A valid custom entry name is a draft and must survive an unrelated revision poll.
      await name.fill('qa-custom-entry');
      const poll = page.waitForResponse(
        async (response) => {
          if (
            !response.ok() ||
            response.request().method() !== 'GET' ||
            new URL(response.url()).pathname !== '/api/discord'
          ) {
            return false;
          }
          const body = await response.json().catch(() => null);
          return body?.bucket_timing?.saved?.bucket_max_seconds === 55;
        },
        { timeout: 20_000 },
      );
      const [externalWrite] = await Promise.all([
        panelCall(page, 'PUT', '/api/discord/bucket-timing', {
          bucket_window_seconds: 15,
          bucket_max_seconds: 55,
          bucket_bump_seconds: 5,
        }),
        poll,
      ]);
      observe('external config write for poll', externalWrite);
      expect(externalWrite).toBe(200);
      await pause(page, 300);
      observe('custom entry name after poll', await name.inputValue());
      expect(await name.inputValue()).toBe('qa-custom-entry');
      // The draft kept the old baseline revision, so discard to load the polled one before the next saves.
      await page.getByRole('button', { name: form.discard, exact: true }).click();
      await pause(page, 200);
      observe('entry name after discard', await name.inputValue());
      expect(await name.inputValue()).toBe('discord');
      await expect(max).toHaveValue('55');
      takeWrites();
      // An empty field: nothing to save, and Enter must not send anything either.
      observe('save disabled with an empty field', await save.isDisabled());
      await token.focus();
      await page.keyboard.press('Enter');
      await pause(page);
      observe('writes after Enter on an empty field', takeWrites());
      // An entry name the keychain refuses.
      await name.fill('bad name!');
      await token.fill('MTIzNDU2Nzg5MDEy.Gabcde.not-a-real-token');
      await pause(page);
      observe('save disabled with an invalid entry name', await save.isDisabled());
      observe('invalid entry name alert', await page.getByRole('alert').allInnerTexts());
      expect(await save.isDisabled()).toBe(true);
      await still(page, 'token-edge', '2-bad-name');
      // A token far past any real one.
      await name.fill('discord');
      // Past the 4096 characters the token check allows.
      await token.fill('A'.repeat(4200));
      await pause(page);
      observe('save disabled after a 4200 character token', await save.isDisabled());
      observe('long token alert', await page.getByRole('alert').allInnerTexts());
      expect(await save.isDisabled()).toBe(true);
      await still(page, 'token-edge', '3-huge-token');
      // A long one the server takes.
      await token.fill('B'.repeat(1500));
      const longResponse = await patchResponse(page, 'discord', () => save.click());
      expect(longResponse.status()).toBe(200);
      expect((await longResponse.json()).token_configured).toBe(true);
      await expect(connectionActionStatus(page)).toHaveText(form.unchanged);
      await pause(page, 500);
      await still(page, 'token-edge', '4-long-token-saved');
      // Reuse a keychain entry instead of typing one.
      await page.locator('#discord-token-source').selectOption('entry');
      await pause(page);
      observe('entry offered first', await page.locator('#discord-token-entry').inputValue());
      observe('entries offered', await page.locator('#discord-token-entry option').allInnerTexts());
      await still(page, 'token-edge', '5-entry-mode');
      await page.locator('#discord-token-entry').selectOption('e2e-discord');
      const entryResponse = await patchResponse(page, 'discord', () => save.click());
      expect(entryResponse.status()).toBe(200);
      expect((await entryResponse.json()).token_source).toEqual({ kind: 'entry', name: 'e2e-discord' });
      await expect(connectionActionStatus(page)).toHaveText(form.unchanged);
      await pause(page, 500);
      observe('source choice after saving an entry', await page.locator('#discord-token-source').inputValue());
      await still(page, 'token-edge', '6-entry-saved');
      // Clear it: the draft notice, the action bar save, the dialog, and a double click on confirm.
      takeWrites();
      await page.getByRole('button', { name: copy.clear, exact: true }).click();
      await expect(page.getByText(form.token.removePlanned, { exact: true })).toBeVisible();
      await pause(page, 250);
      expect(takeWrites(), 'staging token removal must not write').toEqual([]);
      await save.click();
      await expect(page.getByRole('alertdialog')).toBeVisible();
      await pause(page, 500);
      const cleared = await patchResponse(page, 'discord', () =>
        page.getByRole('alertdialog').getByRole('button', { name: copy.clearConfirm, exact: true }).dblclick(),
      );
      expect(cleared.status()).toBe(200);
      expect((await cleared.json()).token_configured).toBe(false);
      await expect(page.getByText(copy.tokenMissing, { exact: true })).toBeVisible();
      await expect(connectionActionStatus(page)).toHaveText(form.unchanged);
      await pause(page, 500);
      const writes = takeWrites();
      observe('writes after a double click on the clear confirm', writes);
      expect(writes).toEqual(['PATCH /api/discord']);
      observe('toasts after a double click on the clear confirm', await toasts(page));
      await still(page, 'token-edge', '7-clear-twice');
      await pause(page, 700);
    } finally {
      await restoreSeededConnection(page);
    }
  },

  /**
   * What the Message Content Intent guide asks for: "save the token below again". With a token
   * already configured, the form offers the entry in use for that, and the save is enabled for it only
   * while the connection is a configuration error (it is the retry).
   */
  async 'intent-resave'(page) {
    const copy = text.pages.discord;
    const form = text.connection;
    await hook('discord-connection', { status: 'connected' });
    try {
      await page.goto('/discord');
      await expect(page.getByRole('heading', { name: copy.title })).toBeVisible();
      // The seed already references the e2e-discord entry, and saving it while connected is nothing to do.
      await hook('discord-connection', { status: 'config_error', reason: 'intent_missing' });
      await page.goto('/discord');
      await expect(page.getByRole('heading', { name: copy.title })).toBeVisible();
      await pause(page, 900);
      const save = page.getByRole('button', { name: form.save, exact: true });
      observe('token description', await page.getByText(copy.tokenConfigured).count());
      observe('save disabled right after the guide says to save again', await save.isDisabled());
      expect(await save.isDisabled()).toBe(true);
      observe('form offers', await page.locator('#discord-token-source option').allInnerTexts());
      await still(page, 'intent-resave', '1-guide');
      await page.locator('#discord-token-source').selectOption('entry');
      await pause(page, 700);
      observe(
        'entry preselected (the entry in use is e2e-discord)',
        await page.locator('#discord-token-entry').inputValue(),
      );
      await still(page, 'intent-resave', '2-entry-mode');
      // The entry in use is the retry: the guide says "save again", and the save is enabled for exactly
      // that while the connection is a configuration error.
      observe('save enabled with the entry in use selected', await save.isEnabled());
      expect(await save.isEnabled()).toBe(true);
      takeWrites();
      const retryResponse = await patchResponse(page, 'discord', () => save.click());
      expect(retryResponse.status()).toBe(200);
      expect(retryResponse.request().postDataJSON()).toEqual({ token: { entry: 'e2e-discord' } });
      expect((await retryResponse.json()).apply.applied).toContain('discord.token');
      await expect(connectionActionStatus(page)).toHaveText(form.unchanged);
      await pause(page, 500);
      observe('writes after the retry', takeWrites());
      await still(page, 'intent-resave', '3-retried');
      // With the connection healthy the same save is nothing to do, and the button says so.
      await hook('discord-connection', { status: 'connected' });
      await page.goto('/discord');
      await expect(page.getByRole('heading', { name: copy.title })).toBeVisible();
      await page.locator('#discord-token-source').selectOption('entry');
      await pause(page, 700);
      observe('save enabled with the entry in use while connected', await save.isEnabled());
      expect(await save.isEnabled()).toBe(false);
      await still(page, 'intent-resave', '4-connected');
    } finally {
      try {
        await restoreSeededConnection(page);
      } finally {
        await hook('discord-connection', { status: 'connected' });
      }
    }
  },

  async 'mixed-save'(page) {
    const copy = text.pages.discord;
    const form = text.connection;
    const entryName = `qa-mixed-${randomUUID()}`;
    await hook('discord-connection', { status: 'connected' });
    try {
      await page.goto('/discord');
      await expect(page.getByRole('heading', { name: copy.title })).toBeVisible();
      const token = page.locator('#discord-token');
      const name = page.locator('#discord-token-name');
      const window = page.getByLabel(text.pages.telegram.bucketFields.window.label);
      await token.fill('MTIzNDU2Nzg5MDEyMzQ1Njc4.Gabcde.not-a-real-token-valuemixed');
      await name.fill(entryName);
      await window.fill('20');
      await expect(page.getByRole('button', { name: form.save, exact: true })).toBeEnabled();
      takeWrites();
      const response = await patchResponse(page, 'discord', () =>
        page.getByRole('button', { name: form.save, exact: true }).click(),
      );
      expect(response.status()).toBe(200);
      expect(response.request().postDataJSON()).toMatchObject({
        token: { value: 'MTIzNDU2Nzg5MDEyMzQ1Njc4.Gabcde.not-a-real-token-valuemixed', name: entryName },
        bucket_timing: { bucket_window_seconds: 20 },
      });
      const body = await response.json();
      expect(body.token_source).toEqual({ kind: 'entry', name: entryName });
      expect(body.bucket_timing.saved.bucket_window_seconds).toBe(20);
      await expect(connectionActionStatus(page)).toHaveText(form.unchanged);
      const readBack = await page.evaluate(async () => await (await fetch('/api/discord')).json());
      observe('mixed save read back', {
        token_source: readBack.token_source,
        bucket_timing: readBack.bucket_timing,
      });
      expect(readBack.token_source).toEqual({ kind: 'entry', name: entryName });
      expect(readBack.bucket_timing.saved.bucket_window_seconds).toBe(20);
      expect(readBack.bucket_timing.active.bucket_window_seconds).toBe(20);
      await pause(page, 600);
      await still(page, 'mixed-save', '1-saved');
      const writes = takeWrites();
      observe('mixed save writes', writes);
      expect(writes).toEqual(['PATCH /api/discord']);
    } finally {
      try {
        await restoreSeededConnection(page);
        const restored = await page.evaluate(async () => {
          const view = await (await fetch('/api/discord')).json();
          return { token: view.token_source, timing: view.bucket_timing };
        });
        observe('mixed save restored seed', restored);
        const timing = { bucket_window_seconds: 15, bucket_max_seconds: 60, bucket_bump_seconds: 5 };
        expect(restored).toEqual({
          token: { kind: 'entry', name: 'e2e-discord' },
          timing: { saved: timing, active: timing },
        });
      } finally {
        const cleanup = await page.evaluate(
          async (name) => (await fetch(`/api/keychain/${encodeURIComponent(name)}`, { method: 'DELETE' })).status,
          entryName,
        );
        observe('mixed token entry cleanup', cleanup);
        expect(cleanup).toBe(200);
      }
    }
  },

  async 'bucket-timing'(page) {
    // Whatever step it stops at, the seeded timing goes back: later flows and captures read it.
    try {
      await bucketTiming(page);
    } finally {
      await restoreSeededConnection(page);
    }
  },
};
