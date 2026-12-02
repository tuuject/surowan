/**
 * Playground screenshots: input held before a release, and the result of one.
 *
 * The rooms come from the E2E fixture (`e2e/server-fixtures.ts`) with one held
 * message each; anything typed here goes through the real composer, and the
 * release runs the real room runtime with its scripted fake model.
 */
import { docsSeedText } from '../e2e/docs-locale.ts';
import { adminUrl, e2eFetch } from '../e2e/helpers.ts';
import { captureScreenshot } from './capture.ts';
import { expect, test } from './fixtures.ts';
import { docsLabels } from './labels.ts';

interface PlaygroundPayload {
  readonly rooms: readonly { readonly id: string; readonly title: string }[];
}

async function seededRoom(index: number): Promise<{ readonly id: string; readonly title: string }> {
  const payload = await e2eFetch<PlaygroundPayload>('/playground-seed');
  const room = payload.rooms[index];
  if (room === undefined) {
    throw new Error(`the docs fixture seeded no playground room at index ${String(index)}`);
  }
  return room;
}

test('playground/hold-pending', async ({ page, docLocale }) => {
  const labels = docsLabels(docLocale);
  const seed = docsSeedText(docLocale);
  // The second seeded room is untouched by the release scenario below.
  const room = await seededRoom(1);
  await page.goto(await adminUrl(`/playground?room=${room.id}`));
  await expect(page.getByRole('heading', { name: room.title, level: 2 })).toBeVisible();
  await expect(page.getByText(labels.playground.pending(1), { exact: true }).first()).toBeVisible();
  await expect(page.getByText(labels.playground.held, { exact: true }).first()).toBeVisible();

  // One more message through the real composer: two pending, still no run.
  await page.getByRole('textbox', { name: labels.playground.composer, exact: true }).fill(seed.playground.followUp);
  await page.getByRole('button', { name: labels.playground.send, exact: true }).click();
  await expect(page.getByText(labels.playground.pending(2), { exact: true }).first()).toBeVisible();
  // The counter and the timeline poll independently: wait for the message itself.
  const timeline = page.getByRole('list', { name: labels.playground.timelineHeading, exact: true });
  await expect(timeline.getByText(seed.playground.followUp, { exact: true })).toBeVisible();
  await expect(page.getByText(labels.playground.held, { exact: true })).toHaveCount(2);

  await expect(page.getByRole('heading', { name: labels.playground.inspectorHeading, exact: true })).toBeVisible();
  await expect(page.getByText(labels.playground.runsEmpty, { exact: true }).first()).toBeVisible();

  await captureScreenshot(page, docLocale, 'playground/hold-pending');
});

test('playground/release-result', async ({ page, docLocale }) => {
  const labels = docsLabels(docLocale);
  const seed = docsSeedText(docLocale);
  const room = await seededRoom(0);
  // The room runtime's fake model publishes exactly this reply on its next turn.
  await e2eFetch('/playground-model', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ steps: [{ send: seed.playground.reply }] }),
  });

  await page.goto(await adminUrl(`/playground?room=${room.id}`));
  await expect(page.getByRole('heading', { name: room.title, level: 2 })).toBeVisible();
  await page.getByRole('button', { name: labels.playground.release(1), exact: true }).click();

  // The reply is the run's output; the inspector then shows the finished run.
  const timeline = page.getByRole('list', { name: labels.playground.timelineHeading, exact: true });
  await expect(timeline.getByText(seed.playground.reply, { exact: true })).toBeVisible({ timeout: 30_000 });
  await expect(page.getByText(labels.playground.completed, { exact: true }).first()).toBeVisible({ timeout: 30_000 });
  await expect(page.getByRole('link', { name: labels.playground.audit, exact: true })).toBeVisible();

  await captureScreenshot(page, docLocale, 'playground/release-result');
});
