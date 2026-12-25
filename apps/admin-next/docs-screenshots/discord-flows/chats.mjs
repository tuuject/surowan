/** The Chats page on the Discord tab: adding, validating, editing and removing channels, and the platform tabs. */
import {
  SNOWFLAKE,
  addChannel,
  baseURL,
  chatRow,
  chatRows,
  dropChannel,
  expect,
  observe,
  pause,
  still,
  takeWrites,
  text,
  toasts,
  withChannels,
} from './kit.mjs';

/** Opens the sectioned Chat options page the row's pencil links to. */
async function openOptions(page, needle) {
  const row = chatRow(page, needle);
  await expect(row).toBeVisible();
  await row.getByTestId('chat-edit').click();
  await expect(page).toHaveURL(/\/chats\//);
  await expect(page.locator('[data-page-section="basic"]')).toBeVisible();
}

/** Saves through the floating bar and waits for the status to settle. */
async function saveOptions(page) {
  const response = page.waitForResponse(
    (candidate) => candidate.request().method() === 'PATCH' && /\/api\/chats\/[^?]+\?/.test(candidate.url()),
  );
  await page.getByRole('button', { name: text.pages.chats.options.save, exact: true }).click();
  const saved = await response;
  expect(saved.ok()).toBe(true);
  await expect(page.locator('#chat-options-status')).toHaveText(text.pages.chats.options.unchanged);
}

/** Back to the Discord allowlist. */
async function backToList(page) {
  await page.goto('/chats?host=discord');
  await expect(page.getByRole('heading', { name: text.pages.chats.allowlistTitle })).toBeVisible();
}

export const flows = {
  async chats(page) {
    await withChannels(page, [SNOWFLAKE], async () => {
      const chats = text.pages.chats;
      await page.goto('/chats?host=discord');
      await expect(page.getByRole('heading', { name: chats.allowlistTitle })).toBeVisible();
      await still(page, 'chats', '1-list');
      // Add a channel by its Snowflake: a string all the way, never read as a number.
      await page.getByRole('button', { name: chats.addChat, exact: true }).first().click();
      await page.getByLabel(chats.discordChatIdLabel).fill(SNOWFLAKE);
      await pause(page);
      await still(page, 'chats', '2-add-dialog');
      await page.getByRole('button', { name: chats.saveChat, exact: true }).click();
      await expect(page.getByText(SNOWFLAKE).first()).toBeVisible();
      await pause(page, 1200);
      await still(page, 'chats', '3-added');

      // The pencil opens the sectioned options page; `at_only` means only an @mention opens a batch.
      await openOptions(page, SNOWFLAKE);
      const participation = page.locator('[data-page-section="participation"]');
      await participation.getByRole('radio', { name: chats.modeAtOnly }).check();
      await pause(page);
      await still(page, 'chats', '4-at-only');
      await saveOptions(page);
      await pause(page, 600);
      await still(page, 'chats', '5-at-only-saved');

      // Group memory.
      const memory = page.locator('[data-page-section="groupMemory"]');
      await memory.getByLabel(chats.groupMemoryEnable).check();
      await memory.scrollIntoViewIfNeeded();
      await pause(page);
      await still(page, 'chats', '6-group-memory');
      await saveOptions(page);
      await pause(page, 600);

      // Remove it again from the list.
      await backToList(page);
      const row = chatRow(page, SNOWFLAKE);
      await row.getByRole('button', { name: chats.moreActions }).click();
      await page.getByRole('menuitem', { name: chats.remove }).click();
      await pause(page);
      await still(page, 'chats', '7-remove-dialog');
      await page.getByRole('button', { name: chats.removeConfirm, exact: true }).click();
      await expect(page.getByText(SNOWFLAKE)).toHaveCount(0);
      await pause(page, 1200);
      await still(page, 'chats', '8-removed');
    });
  },

  async 'chat-validation'(page) {
    await withChannels(page, [SNOWFLAKE], async () => {
      const chats = text.pages.chats;
      await page.goto('/chats?host=discord');
      await expect(page.getByRole('heading', { name: chats.allowlistTitle })).toBeVisible();
      await page.getByRole('button', { name: chats.addChat, exact: true }).first().click();
      const dialog = page.getByRole('dialog');
      await expect(dialog).toBeVisible();
      const id = page.getByLabel(chats.discordChatIdLabel);
      const saveChat = page.getByRole('button', { name: chats.saveChat, exact: true });
      const tryId = async (value, step) => {
        await id.fill(value);
        await saveChat.click();
        await pause(page, 650);
        observe(`id ${JSON.stringify(value)}`, await dialog.getByRole('alert').allInnerTexts());
        await still(page, 'chat-validation', step);
      };
      await tryId('12345', '1-short');
      await tryId('11223344556677889a', '2-letters');
      await tryId('11223344556677889900', '3-twenty-digits');
      await tryId('9999999999999999999', '4-nineteen-nines');
      await tryId('1122334455667788990', '5-duplicate');
      // Cancel closes it without writing.
      takeWrites();
      await page.getByRole('button', { name: text.common.cancel, exact: true }).click();
      await expect(dialog).toBeHidden();
      observe('writes after cancel', takeWrites());
      // A valid one, saved with a double click.
      await page.getByRole('button', { name: chats.addChat, exact: true }).first().click();
      await id.fill(SNOWFLAKE);
      await pause(page, 500);
      await saveChat.dblclick();
      await expect(dialog).toBeHidden();
      observe('writes after a double click on save', takeWrites());
      await pause(page, 900);
      observe('rows holding the new channel', await chatRows(page).filter({ hasText: SNOWFLAKE }).count());
      await still(page, 'chat-validation', '6-added');
      // Remove it with a double click on the confirm button.
      const row = chatRow(page, SNOWFLAKE);
      await row.getByRole('button', { name: chats.moreActions }).click();
      await page.getByRole('menuitem', { name: chats.remove }).click();
      await expect(page.getByRole('alertdialog')).toBeVisible();
      await pause(page, 500);
      takeWrites();
      await page.getByRole('alertdialog').getByRole('button', { name: chats.removeConfirm, exact: true }).dblclick();
      await pause(page, 700);
      observe('writes after a double click on remove', takeWrites());
      observe('toasts after a double click on remove', await toasts(page));
      await still(page, 'chat-validation', '7-removed-twice');
      await pause(page, 1500);
    });
  },

  async 'chat-hours'(page) {
    const chats = text.pages.chats;
    await page.goto('/chats?host=discord');
    await expect(page.getByRole('heading', { name: chats.allowlistTitle })).toBeVisible();
    await addChannel(page, SNOWFLAKE);
    try {
      await page.reload();
      const row = chatRow(page, SNOWFLAKE);
      await expect(row).toBeVisible();
      await still(page, 'chat-hours', '1-added');
      // The row menu no longer carries the per-Chat editors; the pencil opens the page.
      await row.getByRole('button', { name: chats.moreActions }).click();
      await pause(page);
      observe('row menu', await page.getByRole('menuitem').allInnerTexts());
      await still(page, 'chat-hours', '2-menu');
      await page.keyboard.press('Escape');
      await openOptions(page, SNOWFLAKE);
      const participation = page.locator('[data-page-section="participation"]');
      observe('radios', await participation.getByRole('radio').count());
      await participation.getByRole('radio', { name: chats.modeAtOnly }).check();
      await pause(page);
      await still(page, 'chat-hours', '3-at-only');
      await saveOptions(page);
      await pause(page, 600);
      await backToList(page);
      observe('row after at_only', (await chatRow(page, SNOWFLAKE).innerText()).replace(/\s+/g, ' '));
      await still(page, 'chat-hours', '4-at-only-saved');
      // Reopen: the saved mode is still selected.
      await backToList(page);
      await openOptions(page, SNOWFLAKE);
      await pause(page);
      observe(
        'at_only still selected after reopening',
        await page
          .locator('[data-page-section="participation"]')
          .getByRole('radio', { name: chats.modeAtOnly })
          .isChecked(),
      );
      await still(page, 'chat-hours', '5-reopened');
      await page
        .locator('[data-page-section="participation"]')
        .getByRole('radio', { name: chats.modeUnrestricted })
        .check();
      await saveOptions(page);
      await pause(page, 600);
      await backToList(page);
      observe('row after switching it off', (await chatRow(page, SNOWFLAKE).innerText()).replace(/\s+/g, ' '));
      await still(page, 'chat-hours', '6-off');
    } finally {
      observe('cleanup', await dropChannel(page, SNOWFLAKE));
    }
  },

  async 'chat-settings'(page) {
    const chats = text.pages.chats;
    await page.goto('/chats?host=discord');
    await expect(page.getByRole('heading', { name: chats.allowlistTitle })).toBeVisible();
    await addChannel(page, SNOWFLAKE);
    try {
      await page.reload();
      const row = chatRow(page, SNOWFLAKE);
      await expect(row).toBeVisible();
      // Group memory on, then off, on the options page.
      await openOptions(page, SNOWFLAKE);
      const memory = page.locator('[data-page-section="groupMemory"]');
      await memory.getByLabel(chats.groupMemoryEnable).check();
      await memory.scrollIntoViewIfNeeded();
      await pause(page, 500);
      await still(page, 'chat-settings', '1-group-memory-on');
      await saveOptions(page);
      await pause(page, 600);
      await backToList(page);
      observe('row after group memory on', (await chatRow(page, SNOWFLAKE).innerText()).replace(/\s+/g, ' '));
      await openOptions(page, SNOWFLAKE);
      observe('group memory still on after reopening', await memory.getByLabel(chats.groupMemoryEnable).isChecked());
      await memory.getByLabel(chats.groupMemoryEnable).uncheck();
      await saveOptions(page);
      await pause(page, 600);
      await backToList(page);
      observe('row after group memory off', (await chatRow(page, SNOWFLAKE).innerText()).replace(/\s+/g, ' '));
      await still(page, 'chat-settings', '2-group-memory-off');

      // The basic section: a Discord channel has no Topic field and its id is fixed.
      await openOptions(page, SNOWFLAKE);
      const basic = page.locator('[data-page-section="basic"]');
      observe('topic field offered', await basic.getByLabel(chats.topicIdsLabel).count());
      observe('id read only', await basic.getByLabel(chats.discordChatIdLabel).getAttribute('readonly'));
      await pause(page, 500);
      await still(page, 'chat-settings', '3-basic-section');
      await basic.locator('select').nth(1).selectOption({ index: 2 });
      await pause(page, 500);
      await still(page, 'chat-settings', '4-model-picked');
      await saveOptions(page);
      await pause(page, 600);
      await backToList(page);
      observe('row after a model override', (await chatRow(page, SNOWFLAKE).innerText()).replace(/\s+/g, ' '));
      // The expanded row lists every setting; none of them is a Topic list, proactive reply or entry gate.
      const row2 = chatRow(page, SNOWFLAKE);
      await row2
        .getByRole('button', { name: text.layout.business.toggleRowDetails })
        .or(row2.getByRole('button', { name: chats.showSettings }))
        .click();
      await pause(page, 700);
      await still(page, 'chat-settings', '5-expanded');
      // Back to the global model.
      await openOptions(page, SNOWFLAKE);
      await page.locator('[data-page-section="basic"]').locator('select').nth(1).selectOption('inherit');
      await saveOptions(page);
      await pause(page, 600);
      // An explicit MCP binding: refused with no server picked, saved with one, and still there on reopening.
      const mcp = page.locator('[data-page-section="mcp"]');
      await mcp.getByRole('radio', { name: chats.mcpExplicit }).check();
      await pause(page, 500);
      // The bar disables Save while the binding is invalid; the section names the field.
      observe('explicit binding with no server picked', await mcp.getByRole('alert').allInnerTexts());
      observe(
        'save disabled with no server picked',
        await page.getByRole('button', { name: text.pages.chats.options.save, exact: true }).isDisabled(),
      );
      await mcp.scrollIntoViewIfNeeded();
      await still(page, 'chat-settings', '6-mcp-nothing-picked');
      await mcp.getByRole('switch').last().click();
      await saveOptions(page);
      await pause(page, 600);
      await backToList(page);
      await openOptions(page, SNOWFLAKE);
      observe(
        'explicit binding still chosen after reopening',
        await page.locator('[data-page-section="mcp"]').getByRole('radio', { name: chats.mcpExplicit }).isChecked(),
      );
      await page.locator('[data-page-section="mcp"]').scrollIntoViewIfNeeded();
      await pause(page, 500);
      await still(page, 'chat-settings', '7-mcp-reopened');
      await page.locator('[data-page-section="mcp"]').getByRole('radio', { name: chats.mcpInherit }).check();
      await saveOptions(page);
      await pause(page, 600);
    } finally {
      observe('cleanup', await dropChannel(page, SNOWFLAKE));
    }
  },

  async 'host-tabs'(page) {
    const chats = text.pages.chats;
    const search = page.getByPlaceholder(chats.searchChats);
    const where = () => page.url().replace(baseURL, '');
    const rows = async () => (await chatRows(page).allInnerTexts()).map((row) => row.replace(/\s+/g, ' ').slice(0, 34));
    const look = async (label) => {
      await pause(page, 600);
      observe(label, { url: where(), rows: await rows(), search: await search.inputValue() });
    };
    await page.goto('/chats');
    await expect(page.getByRole('heading', { name: chats.allowlistTitle })).toBeVisible();
    await look('Telegram tab');
    await still(page, 'host-tabs', '1-telegram');
    // A half-typed search, not applied, then over to Discord.
    await search.fill('产品');
    await page.getByRole('tab', { name: 'Discord' }).click();
    await look('Discord tab, a draft left in the box');
    await still(page, 'host-tabs', '2-discord-draft');
    await search.fill('gener');
    await search.press('Enter');
    await look('Discord, search gener');
    await still(page, 'host-tabs', '3-discord-search');
    await search.fill('zzz');
    await search.press('Enter');
    await look('Discord, search zzz');
    await still(page, 'host-tabs', '4-discord-nothing');
    await page.getByRole('tab', { name: 'Telegram' }).click();
    await look('Telegram tab again');
    await page.goBack();
    await look('Back');
    await page.goBack();
    await look('Back again');
    await page.goForward();
    await look('Forward');
    await still(page, 'host-tabs', '5-after-history');
    // A link with a platform that does not exist.
    await page.goto('/chats?host=bogus');
    await look('?host=bogus');
    await pause(page, 800);
  },
};
