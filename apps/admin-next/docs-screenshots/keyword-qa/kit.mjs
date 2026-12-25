/**
 * Shared helpers and mock-server setup/cleanup for the trigger-keyword QA recordings.
 * Argument parsing, the output folder (`<output>/flows`), sign-in, stills and notes come from the
 * Discord flow kit next door so both scripts share the same command-line contract.
 */
import { assert, expect, GENERAL, observe, pause, settled, state, text } from '../discord-flows/kit.mjs';

export {
  assert,
  baseURL,
  clearFailNextConfigApply,
  colorScheme,
  connectionActionStatus,
  expect,
  failNextConfigApply,
  GENERAL,
  join,
  language,
  notes,
  observe,
  output,
  patchResponse,
  pause,
  settled,
  signIn,
  state,
  stem,
  still,
  takeWrites,
  text,
  toasts,
  viewport,
  wanted,
  watch,
} from '../discord-flows/kit.mjs';

export const TG_GROUP = '-100555000111';
export const TG_PRIVATE = '123456789';
export const DISCORD_GENERAL = GENERAL;

export const chatsRow = (page, needle) =>
  page.locator('tbody tr:visible, li[data-chat-card]:visible').filter({ hasText: needle }).first();

/** Timestamped observation: puts the rough video offset beside the note label. */
export function mark(label, value) {
  const offset = state.startedAt === undefined ? '' : `@${((Date.now() - state.startedAt) / 1000).toFixed(1)}s `;
  observe(`${offset}${label}`, value);
}

export const editableChips = (container) => container.locator('ul li:has(button)');
export const readonlyTags = (container) => container.locator('ul li:not(:has(button))');
export const chipTexts = async (container) =>
  (await editableChips(container).allInnerTexts()).map((value) => value.trim()).filter(Boolean);

export async function openParticipation(page, path, needle) {
  await page.goto(path);
  await expect(page.getByRole('main')).toBeVisible();
  await settled(page);
  const row = chatsRow(page, needle);
  await expect(row).toBeVisible();
  await row.locator('[data-testid="chat-edit"]').click();
  await expect(page).toHaveURL(/\/chats\//);
  const section = page.locator('[data-page-section="participation"]');
  await expect(section).toBeVisible();
  // The options page is one long scroll; bring the section into the still's frame.
  await section.scrollIntoViewIfNeeded();
  await pause(page, 350);
  return section;
}

/** The options page's action-bar status line. */
export const optionsStatus = (page) => page.locator('#chat-options-status');

/** Brings a section back into the still's frame after an edit scrolled it away. */
export async function showSection(section) {
  await section.scrollIntoViewIfNeeded();
  await section.page().waitForTimeout(150);
}

/**
 * Saves the options page through its floating bar (the bar sits outside the
 * sections) and waits for the PATCH to land and the status to settle. With
 * `changed: false` the bar must be disabled and no write may be sent.
 */
export async function saveOptionsPage(page, { changed = true } = {}) {
  const save = page.getByRole('button', { name: text.pages.chats.options.save, exact: true });
  if (!changed) {
    await expect(save).toBeDisabled();
    return null;
  }
  const response = page.waitForResponse(
    (candidate) => candidate.request().method() === 'PATCH' && /\/api\/chats\/[^?]+\?/.test(candidate.url()),
  );
  await save.click();
  const saved = await response;
  assert(saved.ok(), `the Chat options save answered ${saved.status()}`);
  await expect(optionsStatus(page)).toHaveText(text.pages.chats.options.unchanged);
  return saved;
}

export async function closeDialog(page) {
  // The options page is a route, not a dialog: leaving it returns to the list,
  // on the host the page was opened under.
  const host = new URL(page.url()).searchParams.get('host');
  await page.goto(host === 'discord' ? '/chats?host=discord' : '/chats');
  await expect(page.getByRole('main')).toBeVisible();
  await pause(page, 200);
}

/** Current saved/active values the UI is supposed to reflect. */
export async function apiState(page) {
  return page.evaluate(async () => {
    const get = async (path) => await (await fetch(path)).json();
    const [telegram, discord, chats, chatsDiscord] = await Promise.all([
      get('/api/telegram'),
      get('/api/discord'),
      get('/api/chats'),
      get('/api/chats?host=discord'),
    ]);
    const chat = (view, id) => {
      const item = view.items.find((entry) => entry.id === id);
      return {
        saved: item?.saved?.participation ?? null,
        active: item?.active?.participation ?? null,
      };
    };
    return {
      telegramKeywords: telegram.trigger_keywords,
      discordKeywords: discord.trigger_keywords,
      telegramGlobal: chats.global_participation ?? null,
      discordGlobal: chatsDiscord.global_participation ?? null,
      telegramGroup: chat(chats, '-100555000111'),
      discordGeneral: chat(chatsDiscord, '1122334455667788990'),
      restartRequired: { chats: chats.restart_required, discord: chatsDiscord.restart_required },
    };
  });
}

let baseline = null;

export async function captureBaseline(page) {
  baseline = await page.evaluate(async () => {
    const get = async (path) => await (await fetch(path)).json();
    const [telegram, discord, chats, chatsDiscord] = await Promise.all([
      get('/api/telegram'),
      get('/api/discord'),
      get('/api/chats'),
      get('/api/chats?host=discord'),
    ]);
    const participation = (view, id) => view.items.find((entry) => entry.id === id)?.saved?.participation ?? null;
    return {
      telegramKeywords: telegram.trigger_keywords.saved,
      discordKeywords: discord.trigger_keywords.saved,
      telegramGroup: participation(chats, '-100555000111'),
      discordGeneral: participation(chatsDiscord, '1122334455667788990'),
    };
  });
  return baseline;
}

async function writeGlobalKeywords(page, host, keywords) {
  return page.evaluate(
    async ({ host, keywords }) => {
      const view = await (await fetch(`/api/${host}`)).json();
      const current = view.trigger_keywords?.saved ?? [];
      if (JSON.stringify(current) === JSON.stringify(keywords)) {
        return { wrote: false, current };
      }
      const response = await fetch(`/api/${host}/trigger-keywords`, {
        method: 'PUT',
        headers: { 'content-type': 'application/json', 'if-match': view.revision },
        body: JSON.stringify({ trigger_keywords: keywords }),
      });
      return { wrote: true, status: response.status };
    },
    { host, keywords },
  );
}

async function writeChatParticipation(page, host, id, body) {
  return page.evaluate(
    async ({ host, id, body }) => {
      const listPath = host === 'discord' ? '/api/chats?host=discord' : '/api/chats';
      const view = await (await fetch(listPath)).json();
      const response = await fetch(`/api/chats/${encodeURIComponent(id)}${host === 'discord' ? '?host=discord' : ''}`, {
        method: 'PATCH',
        headers: { 'content-type': 'application/json', 'if-match': view.revision },
        body: JSON.stringify({ participation: body }),
      });
      return response.status;
    },
    { host, id, body },
  );
}

async function restoreChat(page, host, id, target) {
  return page.evaluate(
    async ({ host, id, target }) => {
      const listPath = host === 'discord' ? '/api/chats?host=discord' : '/api/chats';
      const view = await (await fetch(listPath)).json();
      const current = view.items.find((entry) => entry.id === id)?.saved?.participation ?? null;
      const body = {};
      const targetKeywords = target?.trigger_keywords ?? [];
      const currentKeywords = current?.trigger_keywords ?? [];
      if (JSON.stringify(currentKeywords) !== JSON.stringify(targetKeywords)) {
        body.trigger_keywords = targetKeywords;
      }
      const switchField = host === 'discord' ? 'at_only' : 'ask_only';
      const targetSwitch = target?.[switchField] ?? null;
      const currentSwitch = current?.[switchField] ?? null;
      if (targetSwitch !== currentSwitch) {
        body[switchField] = targetSwitch;
      }
      const targetWindows = target?.active_windows ?? null;
      const currentWindows = current?.active_windows ?? null;
      if (JSON.stringify(currentWindows) !== JSON.stringify(targetWindows)) {
        body.active_windows = targetWindows;
      }
      if (Object.keys(body).length === 0) {
        return { wrote: false };
      }
      const response = await fetch(`/api/chats/${encodeURIComponent(id)}${host === 'discord' ? '?host=discord' : ''}`, {
        method: 'PATCH',
        headers: { 'content-type': 'application/json', 'if-match': view.revision },
        body: JSON.stringify({ participation: body }),
      });
      return { wrote: true, status: response.status, body };
    },
    { host, id, target },
  );
}

export async function restoreBaseline(page) {
  if (baseline === null) {
    throw new Error('captureBaseline must run before restoring the mock state');
  }
  const telegram = await writeGlobalKeywords(page, 'telegram', baseline.telegramKeywords);
  const discord = await writeGlobalKeywords(page, 'discord', baseline.discordKeywords);
  const telegramGroup = await restoreChat(page, 'telegram', TG_GROUP, baseline.telegramGroup);
  const discordGeneral = await restoreChat(page, 'discord', DISCORD_GENERAL, baseline.discordGeneral);
  return { telegram, discord, telegramGroup, discordGeneral };
}

export async function prepareFlow(name, page) {
  await restoreBaseline(page);
  if (name === 'tg-ask-only') {
    await writeChatParticipation(page, 'telegram', TG_GROUP, {
      active_windows: null,
      ask_only: null,
      trigger_keywords: ['预约', '发布'],
    });
  }
}

export async function pageMetrics(page) {
  return page.evaluate(() => {
    const doc = document.documentElement;
    return {
      innerWidth: window.innerWidth,
      innerHeight: window.innerHeight,
      clientWidth: doc.clientWidth,
      scrollWidth: doc.scrollWidth,
      bodyScrollWidth: document.body.scrollWidth,
      horizontalOverflow: doc.scrollWidth > doc.clientWidth,
    };
  });
}

export async function locatorRect(locator) {
  return locator.evaluate((el) => {
    const rect = el.getBoundingClientRect();
    const style = getComputedStyle(el);
    const viewportWidth = window.innerWidth;
    return {
      left: Math.round(rect.left),
      right: Math.round(rect.right),
      top: Math.round(rect.top),
      bottom: Math.round(rect.bottom),
      width: Math.round(rect.width),
      height: Math.round(rect.height),
      inViewportX: rect.left >= 0 && rect.right <= viewportWidth,
      overflowRightPx: Math.max(0, Math.round(rect.right - viewportWidth)),
      display: style.display,
      visibility: style.visibility,
    };
  });
}

export async function chipLayout(locator) {
  return locator.evaluate((el) => {
    const rect = el.getBoundingClientRect();
    const button = el.querySelector('button');
    const buttonRect = button?.getBoundingClientRect() ?? null;
    return {
      textLength: el.innerText.trim().length,
      width: Math.round(rect.width),
      height: Math.round(rect.height),
      left: Math.round(rect.left),
      right: Math.round(rect.right),
      scrollWidth: el.scrollWidth,
      clientWidth: el.clientWidth,
      overflow: el.scrollWidth > el.clientWidth + 1,
      inViewportX: rect.left >= 0 && rect.right <= window.innerWidth,
      removeButton:
        buttonRect === null
          ? null
          : {
              left: Math.round(buttonRect.left),
              right: Math.round(buttonRect.right),
              top: Math.round(buttonRect.top),
              bottom: Math.round(buttonRect.bottom),
              width: Math.round(buttonRect.width),
              height: Math.round(buttonRect.height),
              inViewportX: buttonRect.left >= 0 && buttonRect.right <= window.innerWidth,
              inViewportY: buttonRect.top >= 0 && buttonRect.bottom <= window.innerHeight,
              insideChip: buttonRect.left >= rect.left - 1 && buttonRect.right <= rect.right + 1,
            },
    };
  });
}

export async function buttonGeometry(button) {
  return button.evaluate((el) => {
    const rect = el.getBoundingClientRect();
    const style = getComputedStyle(el);
    const lineBoxes = [];
    const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
    let node = walker.nextNode();
    while (node !== null) {
      if ((node.textContent ?? '').trim() !== '') {
        const range = document.createRange();
        range.selectNodeContents(node);
        for (const box of range.getClientRects()) {
          if (box.width > 0 && box.height > 0) {
            lineBoxes.push({
              x: Math.round(box.x),
              y: Math.round(box.y),
              width: Math.round(box.width),
              height: Math.round(box.height),
            });
          }
        }
      }
      node = walker.nextNode();
    }
    return {
      text: el.innerText.trim(),
      width: Math.round(rect.width * 10) / 10,
      height: Math.round(rect.height * 10) / 10,
      textLineBoxes: lineBoxes.length,
      lineBoxes,
      whiteSpace: style.whiteSpace,
      right: Math.round(rect.right),
      viewportWidth: window.innerWidth,
      inViewportX: rect.left >= 0 && rect.right <= window.innerWidth,
    };
  });
}
