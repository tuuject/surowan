/**
 * The Playwright layer is a smoke test: login, every route renders under the
 * production build and CSP, no errors, no writes. It must not assert copy,
 * accessible names or locale, which change with every wording pass; those
 * contracts belong in vitest (status codes, error codes, stored rows).
 */
import { expect, test } from 'vitest';
import { findLines, formatHits, listFiles } from './shared.ts';

test('admin E2E specs locate elements without visible text or accessible names', () => {
  const specs = listFiles('apps/admin-next/e2e', (name) => name.endsWith('.e2e.ts'));
  expect(specs.length).toBeGreaterThan(0);
  const hits = findLines(
    specs,
    /\bgetBy(?:Text|Label|Placeholder|AltText|Title)\(|\bgetByRole\([^)]*\bname\s*:|\.(?:toHaveText|toContainText|toHaveAccessibleName)\(/,
  );
  expect(hits, `use test ids, routes or API state instead:\n${formatHits(hits)}`).toEqual([]);
});
