/** The pages that list or show a Discord channel's data, and the forms that name a platform. */
import {
  baseURL,
  discordIds,
  expect,
  GENERAL,
  hook,
  observe,
  pause,
  settled,
  still,
  text,
  toasts,
  visitLists,
} from './kit.mjs';

export const flows = {
  async 'lists-discord'(page) {
    await visitLists(page, 'lists-discord', [
      ['messages', '/messages?host=discord'],
      ['contexts', '/contexts?host=discord'],
      ['memories', '/memories?host=discord'],
      ['group-memories', '/group-memories?host=discord'],
    ]);
  },

  async 'lists-discord-more'(page) {
    await visitLists(page, 'lists-discord-more', [
      ['alarms', '/alarms?host=discord'],
      ['recurring-alarms', '/recurring-alarms?host=discord'],
      ['invocations', '/invocations?host=discord'],
      ['dictionary', '/dictionary?host=discord&chat=1122334455667788990'],
    ]);
  },

  async 'host-filter'(page) {
    const host = text.layout.business.host;
    const chatLabel = text.layout.business.chat;
    const options = (page) =>
      page
        .locator('datalist option')
        .evaluateAll((items) => items.map((item) => `${item.value}=${item.getAttribute('label')}`));
    for (const path of ['/messages', '/invocations']) {
      await page.goto(path);
      await expect(page.getByRole('main')).toBeVisible();
      await pause(page, 900);
      const chat = page.getByRole('combobox', { name: chatLabel });
      await chat.fill(GENERAL);
      observe(`${path}: chat suggestions before`, await options(page));
      await page.getByLabel(host).selectOption({ label: 'Discord' });
      await pause(page, 800);
      observe(`${path}: chat box after choosing Discord`, await chat.inputValue());
      observe(`${path}: chat suggestions after`, await options(page));
      await still(page, 'host-filter', `${path.slice(1)}-1-chosen`);
      await chat.fill(GENERAL);
      await chat.press('Enter');
      await pause(page, 1100);
      await still(page, 'host-filter', `${path.slice(1)}-2-applied`);
    }
    // "All" on the invocations list with an id both platforms have (the seed's Telegram twin has the
    // channel's digits): the id alone cannot say whose it is, so the field refuses it until a platform
    // is named, either in the platform box or by choosing the suggestion that carries it.
    await page.getByLabel(host).selectOption({ label: text.layout.business.all });
    await pause(page, 600);
    const chat = page.getByRole('combobox', { name: chatLabel });
    await chat.fill(GENERAL);
    observe(
      'all platforms, the shared id: browser validation message',
      await chat.evaluate((el) => el.validationMessage),
    );
    await chat.press('Enter');
    await settled(page);
    observe('all platforms, the shared id: address after Enter', page.url().replace(baseURL, ''));
    observe('all platforms: suggestions', await options(page));
    await still(page, 'host-filter', 'invocations-3-ambiguous');
    // Choosing the Discord suggestion sets the platform and the chat together.
    await chat.fill(`discord:${GENERAL}`);
    observe('after typing the Discord suggestion: platform box, chat box', [
      await page.getByLabel(host).inputValue(),
      await chat.inputValue(),
    ]);
    await chat.press('Enter');
    await settled(page);
    observe(
      'invocations of the Discord channel',
      (await page.getByRole('row').allInnerTexts()).slice(1).map((row) => row.replace(/\s+/g, ' ').slice(0, 50)),
    );
    await still(page, 'host-filter', 'invocations-4-discord-choice');
  },

  async 'memo-discord'(page) {
    const copy = text.pages.memories;
    await page.goto('/memories');
    await expect(page.getByRole('main')).toBeVisible();
    try {
      await pause(page, 900);
      await still(page, 'memo-discord', '1-telegram-list');
      await page.getByRole('button', { name: copy.newMemo }).click();
      const dialog = page.getByRole('dialog');
      await expect(dialog).toBeVisible();
      await pause(page, 700);
      observe('chat choices', await dialog.locator('select option').allInnerTexts());
      await still(page, 'memo-discord', '2-dialog');
      await dialog.getByRole('button', { name: text.common.create, exact: true }).click();
      await pause(page, 500);
      await still(page, 'memo-discord', '3-empty-submit');
      await dialog.locator('select').first().selectOption('discord:1122334455667788991');
      await dialog.getByLabel(copy.summaryLabel).fill('QA memo for the releases channel');
      await dialog.getByLabel(copy.detailLabel).fill('Written from the Memories page for a Discord channel.');
      await pause(page, 500);
      await still(page, 'memo-discord', '4-filled');
      await dialog.getByRole('button', { name: text.common.create, exact: true }).click();
      await expect(dialog).toBeHidden();
      await pause(page, 900);
      observe('toasts after create', await toasts(page));
      // The Memories page follows a new memo to its platform, so the list is Discord's by now.
      observe('address after create', page.url().replace(baseURL, ''));
      observe(
        'the list now shown holds the new memo',
        (await page.getByRole('row').allInnerTexts()).some((row) => row.includes('QA memo')),
      );
      await still(page, 'memo-discord', '5-created');
      await page.getByLabel(text.layout.business.host).selectOption({ label: 'Discord' });
      await page.getByRole('button', { name: text.layout.koi.search }).click();
      await pause(page, 1100);
      await still(page, 'memo-discord', '6-discord-list');
      const mine = page.getByRole('row').filter({ hasText: 'QA memo for the releases channel' });
      observe('rows holding the new memo on the Discord list', await mine.count());
      await mine.first().getByRole('button', { name: text.common.delete, exact: true }).click();
      await page.getByRole('alertdialog').getByRole('button', { name: copy.deleteConfirm, exact: true }).click();
      await pause(page, 1100);
      observe('rows holding the new memo after delete', await mine.count());
      await still(page, 'memo-discord', '7-deleted');
    } finally {
      // Whatever the steps reached, the memo this flow wrote does not stay behind.
      const left = await page.evaluate(async () => {
        const list = await (await fetch('/api/memories?host=discord')).json();
        const mine = list.items.filter((item) => item.summary === 'QA memo for the releases channel');
        const statuses = await Promise.all(
          mine.map(async (item) => (await fetch(`/api/memories/${item.id}`, { method: 'DELETE' })).status),
        );
        return { found: mine.length, statuses };
      });
      // `found: 0` means the flow deleted it itself; any status but 200 or 204 is a memo left behind.
      observe('memos removed by the cleanup', left);
    }
  },

  async 'dictionary-scope'(page) {
    const scope = text.dictionary.scope;
    await page.goto('/dictionary');
    await expect(page.getByRole('main')).toBeVisible();
    await pause(page, 900);
    const select = page.getByRole('combobox', { name: scope.label });
    const choices = await select
      .locator('option')
      .evaluateAll((items) => items.map((item) => [item.value, item.textContent]));
    observe('scope choices', choices);
    let index = 0;
    for (const [value, label] of choices) {
      await select.selectOption(value);
      await pause(page, 1000);
      observe(`choose ${label}`, {
        url: page.url().replace(baseURL, ''),
        rows: (await page.getByRole('row').allInnerTexts())
          .slice(1)
          .map((row) => row.replace(/\s+/g, ' ').slice(0, 60)),
        alerts: await page.getByRole('alert').allInnerTexts(),
      });
      await still(page, 'dictionary-scope', `${++index}-${value.replace(/[^a-z0-9]+/gi, '-')}`);
    }
  },

  /**
   * The mock has no channel with a long name, so the answers of the panel's own API are
   * rewritten in the browser: `general` is called a 100 character channel name with no space in it
   * (Discord's limit, and the worst case for wrapping). Nothing is written to the server.
   */
  async 'long-titles'(page) {
    const LONG =
      'release-notes-and-changelog-discussion-for-the-whole-community-team-please-keep-it-on-topic-1234567890';
    await page.route(/\/api\/(?!live)/, async (route) => {
      const response = await route.fetch();
      const body = await response.text();
      await route.fulfill({
        response,
        body: body
          .replaceAll('"title":"general"', `"title":"${LONG}"`)
          .replaceAll('"chat_title":"general"', `"chat_title":"${LONG}"`),
      });
    });
    const ids = await discordIds(page);
    const stops = [
      ['overview', '/'],
      ['chats', '/chats?host=discord'],
      ['messages', '/messages?host=discord'],
      ['contexts', '/contexts?host=discord'],
      ['memories', '/memories?host=discord'],
      ['group-memories', '/group-memories?host=discord'],
      ['alarms', '/alarms?host=discord'],
      ['invocations', '/invocations?host=discord'],
      ['message-detail', `/messages/${ids.message}`],
      ['dictionary', '/dictionary?host=discord&chat=1122334455667788990'],
    ];
    for (const [name, path] of stops) {
      await page.goto(path);
      await expect(page.getByRole('main')).toBeVisible();
      await expect(page.locator('[data-route-error]')).toHaveCount(0);
      await settled(page);
      const overflow = await page.evaluate(
        () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
      );
      const shown = await page.getByText(LONG.slice(0, 20)).count();
      observe(`${name}: page overflow px, places the long name shows`, [overflow, shown]);
      await still(page, 'long-titles', name, { fullPage: true });
    }
  },

  async 'details-discord'(page) {
    const ids = await discordIds(page);
    const stops = [
      ['message', `/messages/${ids.message}`],
      ['invocation', '/invocations/31002'],
      ['context', `/contexts/${ids.context}`],
    ];
    for (const [name, path] of stops) {
      await page.goto(path);
      await expect(page.getByRole('main')).toBeVisible();
      await expect(page.locator('[data-route-error]')).toHaveCount(0);
      await settled(page);
      const lines = (await page.getByRole('main').innerText()).split('\n').map((line) => line.trim());
      // Every line that names Telegram or a Topic on a page about a Discord channel.
      observe(
        `${name}: lines naming Telegram or a topic`,
        lines.filter((line) => /telegram|话题|topic|thema/i.test(line)),
      );
      observe(
        `${name}: the channel id as shown`,
        lines.filter((line) => line.includes('1122334455667788990')),
      );
      await still(page, 'details-discord', name, { fullPage: true });
    }
    // The run's sends tab.
    await page.goto('/invocations/31002');
    await expect(page.getByRole('main')).toBeVisible();
    await page
      .getByRole('tab', { name: /Telegram|Discord/ })
      .first()
      .click();
    await pause(page, 900);
    await still(page, 'details-discord', 'invocation-sends');
  },

  async 'recurring-discord'(page) {
    const copy = text.pages.recurringAlarms;
    await page.goto('/recurring-alarms?host=discord');
    await expect(page.getByRole('main')).toBeVisible();
    await pause(page, 900);
    await still(page, 'recurring-discord', '1-empty');
    try {
      await page.getByRole('button', { name: copy.newAlarm }).click();
      const dialog = page.getByRole('dialog');
      await expect(dialog).toBeVisible();
      await pause(page, 700);
      const target = dialog.getByRole('combobox', { name: copy.fieldTarget });
      observe(
        'Discord targets offered',
        (await target.locator('option').allInnerTexts()).filter((label) => label.includes('Discord')),
      );
      await dialog.getByLabel(copy.fieldTitle, { exact: true }).fill('QA weekly digest');
      await target.selectOption({ label: '[Discord] general' });
      await dialog.getByLabel(copy.fieldPrompt, { exact: true }).fill('Post the weekly digest of the channel.');
      await pause(page, 600);
      await still(page, 'recurring-discord', '2-filled');
      await dialog.getByRole('button', { name: text.common.create, exact: true }).click();
      await expect(dialog).toBeHidden();
      await pause(page, 1100);
      observe('toasts after create', await toasts(page));
      await still(page, 'recurring-discord', '3-created');
      const mine = page.getByRole('row').filter({ hasText: 'QA weekly digest' });
      observe('rows on the Discord list', await mine.count());
      observe('row', (await mine.first().innerText()).replace(/\s+/g, ' '));
    } finally {
      const left = await page.evaluate(async () => {
        const list = await (await fetch('/api/recurring-alarms?limit=100')).json();
        const mine = list.items.filter((item) => item.title === 'QA weekly digest');
        const statuses = await Promise.all(
          mine.map(async (item) => (await fetch(`/api/recurring-alarms/${item.id}`, { method: 'DELETE' })).status),
        );
        return { found: mine.length, statuses };
      });
      observe('alarms removed by the cleanup (a status but 200 or 204 is one left behind)', left);
    }
  },

  async 'pages-tour'(page) {
    const chats = text.pages.chats;
    await hook('discord-connection', { status: 'connected' });
    const stops = [
      ['overview', '/'],
      ['discord', '/discord'],
      ['chats', '/chats?host=discord'],
      ['messages', '/messages?host=discord'],
      ['invocations', '/invocations?host=discord'],
      ['group-memories', '/group-memories?host=discord'],
      ['dictionary', '/dictionary?host=discord&chat=1122334455667788990'],
    ];
    for (const [name, path] of stops) {
      await page.goto(path);
      await expect(page.getByRole('main')).toBeVisible();
      await expect(page.locator('[data-route-error]')).toHaveCount(0);
      await settled(page);
      const overflow = await page.evaluate(
        () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
      );
      observe(`${name}: horizontal overflow px`, overflow);
      await still(page, 'pages-tour', name, { fullPage: true });
    }
    // The add dialog and the row menu, where a narrow screen is tightest.
    await page.goto('/chats?host=discord');
    await expect(page.getByRole('heading', { name: chats.allowlistTitle })).toBeVisible();
    await page.getByRole('button', { name: chats.addChat, exact: true }).first().click();
    await pause(page, 800);
    await still(page, 'pages-tour', 'add-dialog');
    await page.getByRole('button', { name: text.common.cancel, exact: true }).click();
    await pause(page, 500);
    await page.getByRole('button', { name: chats.moreActions }).first().click();
    await pause(page, 800);
    await still(page, 'pages-tour', 'row-menu');
  },
};
