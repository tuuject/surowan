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

      const row = chatRow(page, SNOWFLAKE);
      // `at_only`: only an @mention opens a batch.
      await row.getByRole('button', { name: chats.moreActions }).click();
      await page.getByRole('menuitem', { name: chats.editActiveHours }).click();
      await page.getByRole('radio', { name: chats.modeAtOnly }).check();
      await pause(page);
      await still(page, 'chats', '4-at-only');
      await page.getByRole('button', { name: text.common.save, exact: true }).click();
      await expect(page.getByRole('dialog')).toBeHidden();
      await pause(page, 1200);
      await still(page, 'chats', '5-at-only-saved');

      // Group memory.
      await row.getByRole('button', { name: chats.moreActions }).click();
      await page.getByRole('menuitem', { name: chats.editGroupMemory }).click();
      await page.getByLabel(chats.groupMemoryEnable).check();
      await pause(page);
      await still(page, 'chats', '6-group-memory');
      await page.getByRole('button', { name: text.common.save, exact: true }).click();
      await expect(page.getByRole('dialog')).toBeHidden();
      await pause(page, 1200);

      // Remove it again.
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
      await row.getByRole('button', { name: chats.moreActions }).click();
      await pause(page);
      observe('row menu', await page.getByRole('menuitem').allInnerTexts());
      await still(page, 'chat-hours', '2-menu');
      await page.getByRole('menuitem', { name: chats.editActiveHours }).click();
      observe('radios', await page.getByRole('radio').count());
      await page.getByRole('radio', { name: chats.modeAtOnly }).check();
      await pause(page);
      await still(page, 'chat-hours', '3-at-only');
      await page.getByRole('button', { name: text.common.save, exact: true }).click();
      await expect(page.getByRole('dialog')).toBeHidden();
      await pause(page, 900);
      observe('row after at_only', (await row.innerText()).replace(/\s+/g, ' '));
      await still(page, 'chat-hours', '4-at-only-saved');
      await row.getByRole('button', { name: chats.moreActions }).click();
      await page.getByRole('menuitem', { name: chats.editActiveHours }).click();
      await pause(page);
      observe(
        'at_only still selected after reopening',
        await page.getByRole('radio', { name: chats.modeAtOnly }).isChecked(),
      );
      await still(page, 'chat-hours', '5-reopened');
      await page.getByRole('radio', { name: chats.modeUnrestricted }).check();
      await page.getByRole('button', { name: text.common.save, exact: true }).click();
      await expect(page.getByRole('dialog')).toBeHidden();
      await pause(page, 900);
      observe('row after switching it off', (await row.innerText()).replace(/\s+/g, ' '));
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
      const openMenu = async (item) => {
        await row.getByRole('button', { name: chats.moreActions }).click();
        await page.getByRole('menuitem', { name: item }).click();
      };
      const dialog = page.getByRole('dialog');
      // Group memory on, then off.
      await openMenu(chats.editGroupMemory);
      await page.getByLabel(chats.groupMemoryEnable).check();
      await pause(page, 500);
      await still(page, 'chat-settings', '1-group-memory-on');
      await page.getByRole('button', { name: text.common.save, exact: true }).click();
      await expect(dialog).toBeHidden();
      await pause(page, 800);
      observe('row after group memory on', (await row.innerText()).replace(/\s+/g, ' '));
      await openMenu(chats.editGroupMemory);
      observe('group memory still on after reopening', await page.getByLabel(chats.groupMemoryEnable).isChecked());
      await page.getByLabel(chats.groupMemoryEnable).uncheck();
      await page.getByRole('button', { name: text.common.save, exact: true }).click();
      await expect(dialog).toBeHidden();
      await pause(page, 800);
      observe('row after group memory off', (await row.innerText()).replace(/\s+/g, ' '));
      await still(page, 'chat-settings', '2-group-memory-off');
      // The edit dialog: a Discord channel has no Topic field and its id is fixed.
      await row.getByRole('button', { name: text.common.edit, exact: true }).click();
      await expect(dialog).toBeVisible();
      observe('topic field offered', await page.getByLabel(chats.topicIdsLabel).count());
      observe('id read only', await page.getByLabel(chats.discordChatIdLabel).getAttribute('readonly'));
      await pause(page, 500);
      await still(page, 'chat-settings', '3-edit-dialog');
      await dialog.locator('select').nth(0).selectOption({ index: 2 });
      await pause(page, 500);
      await still(page, 'chat-settings', '4-model-picked');
      await page.getByRole('button', { name: chats.saveChat, exact: true }).click();
      await expect(dialog).toBeHidden();
      await pause(page, 800);
      observe('row after a model override', (await row.innerText()).replace(/\s+/g, ' '));
      // The expanded row lists every setting; none of them is a Topic list, proactive reply or entry gate.
      await row
        .getByRole('button', { name: text.layout.business.toggleRowDetails })
        .or(row.getByRole('button', { name: chats.showSettings }))
        .click();
      await pause(page, 700);
      await still(page, 'chat-settings', '5-expanded');
      // Back to the global model.
      await row.getByRole('button', { name: text.common.edit, exact: true }).click();
      await dialog.locator('select').nth(0).selectOption('inherit');
      await page.getByRole('button', { name: chats.saveChat, exact: true }).click();
      await expect(dialog).toBeHidden();
      await pause(page, 800);
      // An explicit MCP binding: refused with no server picked, saved with one, and still there on reopening.
      await openMenu(chats.editMcp);
      await dialog.getByRole('radio', { name: chats.mcpExplicit }).check();
      await pause(page, 500);
      await page.getByRole('button', { name: text.common.save, exact: true }).click();
      await pause(page, 500);
      observe('explicit binding with no server picked', await dialog.getByRole('alert').allInnerTexts());
      await still(page, 'chat-settings', '6-mcp-nothing-picked');
      await dialog.getByRole('switch').last().click();
      await page.getByRole('button', { name: text.common.save, exact: true }).click();
      await expect(dialog).toBeHidden();
      await pause(page, 800);
      await openMenu(chats.editMcp);
      observe(
        'explicit binding still chosen after reopening',
        await dialog.getByRole('radio', { name: chats.mcpExplicit }).isChecked(),
      );
      await pause(page, 500);
      await still(page, 'chat-settings', '7-mcp-reopened');
      await dialog.getByRole('radio', { name: chats.mcpInherit }).check();
      await page.getByRole('button', { name: text.common.save, exact: true }).click();
      await expect(dialog).toBeHidden();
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
