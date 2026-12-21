import { expect } from '@playwright/test';
import { adminUrl, test } from './helpers.ts';

/**
 * The Chats form's language control: the dropdown lists the default plus all 11
 * self-named languages (with the Arabic option isolated by dir=auto), saving
 * writes the Chat entry and reopening reads it back, and the default selection
 * removes the field again. Structural selectors only.
 */
test.use({ signedIn: true });

interface ChatList {
  readonly items: readonly { readonly id: string; readonly saved: { readonly language: string | null } | null }[];
}

test('the Chats dialog saves and clears the bot command language', async ({ page }) => {
  await page.goto(await adminUrl('/chats'));
  const row = page.locator('tr:has([data-chat-id="123456789"])').first();
  await expect(row).toBeVisible();
  await row.locator('[data-testid="chat-edit"]').click();
  const dialog = page.getByRole('dialog');
  await expect(dialog).toBeVisible();
  const select = dialog.locator('#chat-language');
  await expect(select).toBeVisible();
  await expect(select.locator('option')).toHaveCount(12);
  await expect(select.locator('option[value=""]')).toHaveCount(1);
  const arabic = select.locator('option[value="ar"]');
  await expect(arabic).toHaveAttribute('dir', 'auto');
  expect(await arabic.textContent()).toBe('العربية');
  await expect(select.locator('option[value="zh-HK"]')).toHaveCount(1);

  await select.selectOption('ja');
  await dialog.locator('button[type="submit"]').click();
  await expect(page.getByRole('dialog')).toHaveCount(0);

  const readChat = async (): Promise<{ readonly saved: boolean; readonly language: unknown }> => {
    const response = await page.request.get(await adminUrl('/api/chats'));
    const view = (await response.json()) as ChatList;
    const chat = view.items.find((item) => item.id === '123456789');
    return { saved: chat?.saved !== null && chat?.saved !== undefined, language: chat?.saved?.language };
  };
  await expect.poll(async () => await readChat()).toEqual({ saved: true, language: 'ja' });

  await page.reload();
  await expect(row).toBeVisible();
  await row.locator('[data-testid="chat-edit"]').click();
  const reopened = page.getByRole('dialog');
  await expect(reopened.locator('#chat-language')).toHaveValue('ja');
  await reopened.locator('#chat-language').selectOption('');
  await reopened.locator('button[type="submit"]').click();
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await expect.poll(async () => await readChat()).toEqual({ saved: true, language: null });
});
