import { expect } from '@playwright/test';
import { adminUrl, test } from './helpers.ts';

/**
 * The switch that opens `/pause` to a group's members: it saves and clears the
 * Chat entry's `pause_by_members`, the list's full settings say who may pause,
 * and a private Chat is not offered it. Structural selectors only.
 */
test.use({ signedIn: true });

const GROUP = '-100997';
const PRIVATE = '123456789';

interface ChatsView {
  readonly revision: string;
  readonly items: readonly {
    readonly id: string;
    readonly saved: { readonly pause_by_members: boolean } | null;
    readonly active: { readonly pause_by_members: boolean } | null;
  }[];
}

test('the Chat options page opens /pause to a group and closes it again', async ({ page }) => {
  const read = async () => (await (await page.request.get(await adminUrl('/api/chats'))).json()) as ChatsView;
  const pauseOf = async () => {
    const chat = (await read()).items.find((item) => item.id === GROUP);
    return [chat?.saved?.pause_by_members, chat?.active?.pause_by_members];
  };
  const created = await page.request.post(await adminUrl('/api/chats'), {
    headers: { 'if-match': (await read()).revision },
    data: { id: GROUP, topic_ids: null, provider: null, model: null, thinking_level: 'low' },
  });
  expect(created.ok(), `creating ${GROUP} failed: ${created.status()}`).toBe(true);

  const toggle = page.locator('[data-page-section="basic"]').getByRole('switch');
  const save = async (): Promise<void> => {
    const saved = page.waitForResponse(
      (response) => response.url().includes('/api/chats/') && response.request().method() === 'PATCH',
    );
    await page.locator('button[type="submit"]').click();
    expect((await saved).ok()).toBe(true);
    await expect(page.locator('button[type="submit"]')).toBeDisabled();
  };

  await page.goto(await adminUrl(`/chats/${GROUP}`));
  await expect(toggle).toHaveCount(1);
  await expect(toggle).not.toBeChecked();
  await toggle.check();
  await save();
  expect(await pauseOf()).toEqual([true, true]);

  await page.reload();
  await expect(toggle).toBeChecked();
  await toggle.uncheck();
  await save();
  expect(await pauseOf()).toEqual([false, false]);
});

test('a private Chat has no such switch', async ({ page }) => {
  await page.goto(await adminUrl(`/chats/${PRIVATE}`));
  const basic = page.locator('[data-page-section="basic"]');
  await expect(basic.locator('#chat-thinking')).toBeVisible();
  await expect(basic.getByRole('switch')).toHaveCount(0);
});
