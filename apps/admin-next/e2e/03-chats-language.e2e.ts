import { expect } from '@playwright/test';
import { adminUrl, test } from './helpers.ts';

/**
 * The Chat options page's language control: the dropdown lists the default plus
 * all 11 self-named languages (with the Arabic option isolated by dir=auto),
 * saving writes the Chat entry and reopening reads it back, and the default
 * selection removes the field again. Structural selectors only.
 */
test.use({ signedIn: true });

interface ChatList {
  readonly items: readonly { readonly id: string; readonly saved: { readonly language: string | null } | null }[];
}

/** Opens the Chat options page from the allowlist row's edit link. */
async function openOptions(page: import('@playwright/test').Page): Promise<void> {
  await page.goto(await adminUrl('/chats'));
  const row = page.locator('tr:has([data-chat-id="123456789"])').first();
  await expect(row).toBeVisible();
  await row.locator('[data-testid="chat-edit"]').click();
  await expect(page).toHaveURL(/\/chats\/123456789/);
  await expect(page.locator('#chat-language')).toBeVisible();
}

test('the Chat options page saves and clears the bot command language', async ({ page }) => {
  await openOptions(page);
  const select = page.locator('#chat-language');
  await expect(select.locator('option')).toHaveCount(12);
  await expect(select.locator('option[value=""]')).toHaveCount(1);
  const arabic = select.locator('option[value="ar"]');
  await expect(arabic).toHaveAttribute('dir', 'auto');
  expect(await arabic.textContent()).toBe('العربية');
  await expect(select.locator('option[value="zh-HK"]')).toHaveCount(1);

  await select.selectOption('ja');
  const saved = page.waitForResponse(
    (response) => response.url().includes('/api/chats/') && response.request().method() === 'PATCH',
  );
  await page.locator('button[type="submit"]').click();
  expect((await saved).ok()).toBe(true);

  const readChat = async (): Promise<{ readonly saved: boolean; readonly language: unknown }> => {
    const response = await page.request.get(await adminUrl('/api/chats'));
    const view = (await response.json()) as ChatList;
    const chat = view.items.find((item) => item.id === '123456789');
    return { saved: chat?.saved !== null && chat?.saved !== undefined, language: chat?.saved?.language };
  };
  await expect.poll(async () => await readChat()).toEqual({ saved: true, language: 'ja' });

  await page.reload();
  await expect(page.locator('#chat-language')).toHaveValue('ja');
  await page.locator('#chat-language').selectOption('');
  const cleared = page.waitForResponse(
    (response) => response.url().includes('/api/chats/') && response.request().method() === 'PATCH',
  );
  await page.locator('button[type="submit"]').click();
  expect((await cleared).ok()).toBe(true);
  await expect.poll(async () => await readChat()).toEqual({ saved: true, language: null });
});
