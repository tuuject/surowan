/**
 * `/chats` options scenes for `ui-capture.mjs`.
 *
 * The Chat editors used to be dialogs opened from the row (the pencil opened
 * `ChatDialog`; 「会话设置」 in the row menu opened the five per-Chat editors).
 * The change moves them onto one sectioned `/chats/$chatId?host=<host>` page,
 * where the pencil is a real link. Every paired scene below detects which
 * revision is running — `data-testid="chat-edit"` is a `<button>` before and an
 * `<a>` after — and photographs the matching surface, so one script pairs
 * `before/` with `after/` without an environment variable.
 *
 * The scenes that only exist on the page (`chat-options-after-*`) skip on the
 * dialog revision through `ui-capture-skip.mjs`; nothing else is needed.
 *
 * The fixture the scenes assume is the docs one plus Discord and a live MCP
 * manager, because the group Chat only exists under `E2E_SEED_LOCALE`:
 *
 *   E2E_PASSKEYS=1 E2E_SEED_LOCALE=zh-CN E2E_DISCORD=1 E2E_MCP_MANAGER=1 \
 *     node apps/admin-next/e2e/server.ts
 *
 * Ids come from the fixture modules rather than from the rendered rows: the
 * group Chat is `DOCS_IDS.groupChatHostId`, the channel is `DISCORD_GENERAL`,
 * and the private Chat is cloned into the list by `stubPrivateChat` because the
 * fixture has no private Chat at all.
 *
 * Two scenes answer an API in the page, both the same in the `before` and
 * `after` phases: `chat-options-private-*` add the private Chat above, and
 * `chat-options-mcp-explicit` makes the fixture's stdio server a wildcard over
 * the tools it advertises, because it only allows `echo` and there would be
 * nothing to narrow.
 *
 * Nothing here saves: every scene only edits a form, so the fixture's config
 * and store are left untouched.
 */
import { strict as assert } from 'node:assert';
import { expect } from '@playwright/test';
import {
  bindMcpNarrowed,
  CHANNEL,
  editorScope,
  enableGroupMemory,
  GROUP,
  MISSING,
  openChats,
  openRowDetails,
  openRowMenu,
  openSection,
  overrideGateThreshold,
  PRIVATE,
  requireOptionsPage,
  setCustomParticipation,
  setCustomProactive,
  stubChatSave,
  stubPrivateChat,
  widenMcpTools,
} from './ui-capture-chat-options-kit.mjs';

export const CHAT_OPTIONS_SCENES = [
  {
    // Both revisions have this menu; after the change it simply has no 会话设置 group.
    id: 'chat-options-row-menu',
    async run(page) {
      await openChats(page);
      await openRowMenu(page, GROUP);
    },
  },
  {
    id: 'chat-options-list-details',
    async run(page) {
      await openChats(page);
      await openRowDetails(page, GROUP);
    },
  },
  {
    id: 'chat-options-basic',
    async run(page) {
      await editorScope(page, { id: GROUP, section: 'basic', feature: 'basic' });
    },
  },
  {
    id: 'chat-options-participation-custom',
    async run(page) {
      const scope = await editorScope(page, { id: GROUP, section: 'participation', feature: 'participation' });
      await setCustomParticipation(scope);
    },
  },
  {
    id: 'chat-options-proactive-custom',
    async run(page) {
      const scope = await editorScope(page, { id: GROUP, section: 'proactive', feature: 'proactive' });
      await setCustomProactive(scope);
    },
  },
  {
    id: 'chat-options-decision-gate',
    async run(page) {
      const scope = await editorScope(page, { id: GROUP, section: 'decisionGate', feature: 'decisionGate' });
      await overrideGateThreshold(scope);
    },
  },
  {
    id: 'chat-options-group-memory',
    async run(page) {
      const scope = await editorScope(page, { id: GROUP, section: 'groupMemory', feature: 'groupMemory' });
      await enableGroupMemory(scope);
    },
  },
  {
    id: 'chat-options-mcp-explicit',
    async run(page) {
      await widenMcpTools(page);
      const scope = await editorScope(page, { id: GROUP, section: 'mcp', feature: 'mcp' });
      await bindMcpNarrowed(scope);
    },
  },
  {
    id: 'chat-options-private-basic',
    async run(page) {
      await stubPrivateChat(page);
      await editorScope(page, { id: PRIVATE, section: 'basic', feature: 'basic' });
    },
  },
  {
    id: 'chat-options-private-menu',
    async run(page) {
      await stubPrivateChat(page);
      await openChats(page);
      await openRowMenu(page, PRIVATE);
    },
  },
  {
    id: 'chat-options-discord-basic',
    async run(page) {
      await editorScope(page, { id: CHANNEL, section: 'basic', feature: 'basic', host: 'discord' });
    },
  },
  {
    id: 'chat-options-discord-participation',
    async run(page) {
      const scope = await editorScope(page, {
        id: CHANNEL,
        section: 'participation',
        feature: 'participation',
        host: 'discord',
      });
      await setCustomParticipation(scope);
    },
  },
  {
    // The notification of a save, next to the save bar.
    id: 'chat-options-save-toast',
    async run(page) {
      await stubChatSave(page);
      await requireOptionsPage(page, 'telegram', 'the save bar only exists on the options page');
      await openSection(page, GROUP, 'basic');
      await page.locator('#chat-language').selectOption('en-US');
      await page.locator('button[type="submit"]').click();
      await expect(page.locator('[data-koi-toast]')).toBeVisible();
    },
  },
  {
    id: 'chat-options-after-dirty',
    async run(page) {
      await requireOptionsPage(page, 'telegram', 'the Chat options page only exists after the change');
      await openSection(page, GROUP, 'basic');
      await page.locator('#chat-language').selectOption('en-US');
      const memory = page.locator('[data-page-section="groupMemory"]');
      await memory.getByRole('switch').first().check();
      await expect(page.locator('#chat-options-status')).toContainText(/项未保存|unsaved/i);
      // Both changed sections carry the nav mark (screen-reader text).
      assert((await page.getByText('，有未保存修改').count()) >= 2, 'the changed sections carry no nav mark');
    },
  },
  {
    // `/pause` opened to members: the switch on, as one unsaved change.
    id: 'chat-options-after-member-pause',
    async run(page) {
      await requireOptionsPage(page, 'telegram', 'the Chat options page only exists after the change');
      const basic = await openSection(page, GROUP, 'basic');
      await basic.getByRole('switch', { name: /用 \/pause 暂停|pause with \/pause/i }).check();
      await expect(page.locator('#chat-options-status')).toContainText(/1 项未保存|1 unsaved/i);
    },
  },
  {
    // Leaving with an unsaved change: the question over the page.
    id: 'chat-options-after-leave',
    async run(page) {
      await requireOptionsPage(page, 'telegram', 'the Chat options page only exists after the change');
      await openSection(page, GROUP, 'basic');
      await page.locator('#chat-language').selectOption('en-US');
      await page.getByRole('link', { name: /返回会话列表|Back to Chats/i }).click();
      await expect(page.getByRole('alertdialog')).toBeVisible();
    },
  },
  {
    id: 'chat-options-after-invalid',
    async run(page) {
      await requireOptionsPage(page, 'telegram', 'the Chat options page only exists after the change');
      await openSection(page, GROUP, 'groupMemory');
      const memory = page.locator('[data-page-section="groupMemory"]');
      const toggle = memory.getByRole('switch').first();
      if (!(await toggle.isChecked())) {
        await toggle.check();
      }
      await memory.getByLabel(/静默分钟数|idle minutes/i).fill('9999');
      // The error belongs to the field now: the input is invalid and the text sits under it.
      await expect(memory.getByLabel(/静默分钟数|idle minutes/i)).toHaveAttribute('aria-invalid', 'true');
      await expect(memory.getByText(/请输入.*1440/)).toBeVisible();
      await expect(page.locator('#chat-options-status')).toContainText(/有字段需要修正|needs attention/i);
      await expect(page.getByRole('button', { name: /保存并应用|Save and apply/i })).toBeDisabled();
    },
  },
  {
    id: 'chat-options-after-not-found',
    async run(page) {
      await requireOptionsPage(page, 'telegram', 'the Chat options page only exists after the change');
      await page.goto(`/chats/${MISSING}?host=`);
      await expect(page.getByText(/这个会话已不在白名单里|not on the allowlist/i).first()).toBeVisible();
    },
  },
  {
    id: 'chat-options-after-private',
    async run(page) {
      await stubPrivateChat(page);
      await requireOptionsPage(page, 'telegram', 'the Chat options page only exists after the change');
      await openSection(page, PRIVATE, 'basic');
      await expect(page.getByRole('heading', { name: /会话选项|Chat options/i })).toBeVisible();
      // A private Chat has Basics and MCP servers, and nothing else.
      await expect(page.locator('[data-page-section]')).toHaveCount(2);
      await expect(page.locator('[data-page-section="mcp"]')).toBeVisible();
      for (const id of ['participation', 'proactive', 'decisionGate', 'groupMemory']) {
        await expect(page.locator(`[data-page-section="${id}"]`)).toHaveCount(0);
      }
    },
  },
  {
    id: 'chat-options-after-discord',
    async run(page) {
      await requireOptionsPage(page, 'discord', 'the Chat options page only exists after the change');
      await openSection(page, CHANNEL, 'basic', 'discord');
      await expect(page.getByRole('heading', { name: /频道选项|Channel options/i })).toBeVisible();
      // A Discord channel has no proactive replies and no entry gate.
      await expect(page.locator('[data-page-section]')).toHaveCount(4);
      for (const id of ['proactive', 'decisionGate']) {
        await expect(page.locator(`[data-page-section="${id}"]`)).toHaveCount(0);
      }
    },
  },
  {
    id: 'chat-options-after-full',
    async run(page) {
      await requireOptionsPage(page, 'telegram', 'the Chat options page only exists after the change');
      await openSection(page, GROUP, 'mcp');
    },
  },
];
