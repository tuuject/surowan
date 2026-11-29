import { expect, type Page } from '@playwright/test';
import { adminBase, adminUrl, stopServer, test, watchPageIssues } from './helpers.ts';

/**
 * The Agentation toolbar in the built bundle under the production CSP. With the
 * developer switch off the shell never requests the toolbar chunk; once the
 * switch is on, the signed-in shell loads it and the toolbar mounts without a
 * console error (a CSP refusal is one), an uncaught error, a write call or a
 * request to another origin.
 *
 * `data-feedback-toolbar` is the library's own marker on its toolbar root; it
 * carries no copy, so the spec stays text-free like the rest of the smoke.
 */
test.use({ signedIn: true });
// The second test turns the switch on; a repeat of the file must start from a fresh, switched-off instance.
test.afterAll(stopServer);

const TOOLBAR = '[data-feedback-toolbar]';

/** Records every request for the lazily loaded toolbar chunk. */
function trackToolbarChunk(page: Page): string[] {
  const requests: string[] = [];
  page.on('request', (request) => {
    if (new URL(request.url()).pathname.includes('agentation-toolbar')) {
      requests.push(request.url());
    }
  });
  return requests;
}

/**
 * Waits until the signed-in shell has rendered. The toolbar's lazy import
 * starts in that same render, so an absent chunk request after this point is
 * not just a slow one.
 */
async function waitForShell(page: Page): Promise<void> {
  await expect(page.locator('main')).not.toBeEmpty();
}

test('the shell does not load the toolbar while the developer switch is off', async ({ page }) => {
  const chunk = trackToolbarChunk(page);
  const finishWatching = watchPageIssues(page);

  await page.goto(await adminUrl('/'));
  await waitForShell(page);

  await expect(page.locator(TOOLBAR)).toHaveCount(0);
  expect(chunk).toEqual([]);
  expect(finishWatching()).toEqual({ consoleErrors: [], pageErrors: [], writeApiCalls: [], externalRequests: [] });
});

test('with the developer switch on, the toolbar mounts under the production CSP', async ({ page }) => {
  const base = await adminBase();
  const developer = (await (await page.request.get(`${base}/api/developer`)).json()) as { revision: string };
  const enabled = await page.request.put(`${base}/api/developer`, {
    headers: { 'if-match': developer.revision, origin: base },
    data: { agentation: true },
  });
  expect(enabled.status()).toBe(200);

  const chunk = trackToolbarChunk(page);
  const finishWatching = watchPageIssues(page);
  await page.goto(await adminUrl('/'));
  await waitForShell(page);

  await expect(page.locator(TOOLBAR).first()).toBeVisible();
  expect(chunk).toHaveLength(1);
  expect(finishWatching()).toEqual({ consoleErrors: [], pageErrors: [], writeApiCalls: [], externalRequests: [] });
});
