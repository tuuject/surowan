/** The connection page: saving and clearing the token, every connection state, the bucket timing. */
import { expect, hook, observe, pause, restoreSeededConnection, still, takeWrites, text, toasts } from './kit.mjs';

const appliedToast = (page) =>
  page.locator('[data-koi-toast]').filter({ hasText: text.models.models.feedback.applied });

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
  await save.click();
  await pause(page, 900);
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
  await save.click();
  await pause(page, 900);
  await still(page, 'bucket-timing', '8-restored');
}

export const flows = {
  async token(page) {
    const copy = text.pages.discord;
    const form = text.connection;
    await hook('discord-connection', { status: 'connected' });
    await page.goto('/discord');
    await expect(page.getByRole('heading', { name: copy.title })).toBeVisible();
    await still(page, 'token', '1-before');
    // A new key: the value goes to the keychain and only its name stays in the file.
    const token = page.locator('#discord-token');
    await token.fill('MTIzNDU2Nzg5MDEyMzQ1Njc4.Gabcde.not-a-real-token-value');
    await pause(page);
    await still(page, 'token', '2-filled');
    await page.getByRole('button', { name: form.save, exact: true }).click();
    await expect(appliedToast(page)).toBeVisible();
    await pause(page, 1200);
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
    await page.getByRole('button', { name: copy.clearConfirm, exact: true }).click();
    await expect(appliedToast(page)).toBeVisible();
    await pause(page, 1200);
    await still(page, 'token', '6-cleared');
    // Once there is no token, the clear action is not offered.
    await expect(page.getByRole('button', { name: copy.clear, exact: true })).toHaveCount(0);
    await restoreSeededConnection(page);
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
    await page.goto('/discord');
    await expect(page.getByRole('heading', { name: copy.title })).toBeVisible();
    const token = page.locator('#discord-token');
    const name = page.locator('#discord-token-name');
    const save = page.getByRole('button', { name: form.save, exact: true });
    await still(page, 'token-edge', '1-start');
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
    await still(page, 'token-edge', '2-bad-name');
    // A token far past any real one.
    await name.fill('discord');
    // Past the 4096 characters the token check allows.
    await token.fill('A'.repeat(4200));
    await pause(page);
    observe('save disabled after a 4200 character token', await save.isDisabled());
    observe('long token alert', await page.getByRole('alert').allInnerTexts());
    await still(page, 'token-edge', '3-huge-token');
    // A long one the server takes.
    await token.fill('B'.repeat(1500));
    await save.click();
    await expect(appliedToast(page)).toBeVisible();
    await pause(page, 1000);
    await still(page, 'token-edge', '4-long-token-saved');
    // Reuse a keychain entry instead of typing one.
    await page.locator('#discord-token-source').selectOption('entry');
    await pause(page);
    observe('entry offered first', await page.locator('#discord-token-entry').inputValue());
    observe('entries offered', await page.locator('#discord-token-entry option').allInnerTexts());
    await still(page, 'token-edge', '5-entry-mode');
    await page.locator('#discord-token-entry').selectOption('e2e-discord');
    await save.click();
    await expect(appliedToast(page)).toBeVisible();
    await pause(page, 1000);
    observe('source choice after saving an entry', await page.locator('#discord-token-source').inputValue());
    await still(page, 'token-edge', '6-entry-saved');
    // Clear it: the draft notice, the action bar save, the dialog, and a double click on confirm.
    await page.getByRole('button', { name: copy.clear, exact: true }).click();
    await expect(page.getByText(form.token.removePlanned, { exact: true })).toBeVisible();
    takeWrites();
    await save.click();
    await expect(page.getByRole('alertdialog')).toBeVisible();
    await pause(page, 500);
    await page.getByRole('alertdialog').getByRole('button', { name: copy.clearConfirm, exact: true }).dblclick();
    await pause(page, 800);
    observe('writes after a double click on the clear confirm', takeWrites());
    observe('toasts after a double click on the clear confirm', await toasts(page));
    await still(page, 'token-edge', '7-clear-twice');
    await pause(page, 1500);
    await restoreSeededConnection(page);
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
    takeWrites();
    await save.click();
    await expect(appliedToast(page)).toBeVisible();
    await pause(page, 900);
    observe('writes after the retry', takeWrites());
    await still(page, 'intent-resave', '3-retried');
    // With the connection healthy the same save is nothing to do, and the button says so.
    await hook('discord-connection', { status: 'connected' });
    await page.goto('/discord');
    await expect(page.getByRole('heading', { name: copy.title })).toBeVisible();
    await page.locator('#discord-token-source').selectOption('entry');
    await pause(page, 700);
    observe('save enabled with the entry in use while connected', await save.isEnabled());
    await still(page, 'intent-resave', '4-connected');
    await restoreSeededConnection(page);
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
