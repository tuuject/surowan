/**
 * When a page has finished loading, for pages that never go quiet. `networkidle` cannot settle on a
 * live page: the Invocations list keeps an `EventSource` open for its change stream, and Chromium
 * counts that request as in flight forever. This tracks every request except the live streams and
 * waits for the list's own loading state (`aria-busy`) to clear, so a screenshot is taken of the
 * loaded or the empty list and never of the skeleton.
 *
 * A request that has been in flight for `STUCK_MS` is not waited for any longer: the dev server can
 * leave a module request hanging while it re-optimizes a dependency, and a capture must not deadlock
 * on that. It is the `aria-busy` check, not the request count, that says the data has arrived.
 */
const LIVE_STREAMS = '/api/live/';
const QUIET_MS = 300;
const STUCK_MS = 6_000;
const GIVE_UP_MS = 30_000;

/** Call once per page before it navigates; the returned function waits for the current load to settle. */
export function trackRequests(page) {
  const pending = new Map();
  const track = (request) => {
    if (request.isNavigationRequest() && request.frame() === page.mainFrame()) {
      // A new document: whatever the old one still had in flight was cancelled with it, and the browser
      // reports no end for those requests.
      pending.clear();
    }
    if (!new URL(request.url()).pathname.startsWith(LIVE_STREAMS)) {
      pending.set(request, Date.now());
    }
  };
  const done = (request) => pending.delete(request);
  page.on('request', track);
  page.on('requestfinished', done);
  page.on('requestfailed', done);
  const inFlight = () => [...pending.values()].filter((since) => Date.now() - since < STUCK_MS).length;
  return async function settled() {
    const deadline = Date.now() + GIVE_UP_MS;
    let quietSince = null;
    for (;;) {
      const busy = await page.evaluate(() => document.querySelector('main [aria-busy="true"]') !== null);
      if (inFlight() === 0 && !busy) {
        quietSince ??= Date.now();
        if (Date.now() - quietSince >= QUIET_MS) {
          break;
        }
      } else {
        quietSince = null;
      }
      if (Date.now() > deadline) {
        throw new Error(`The page did not settle: ${inFlight()} requests in flight, busy=${busy}`);
      }
      await page.waitForTimeout(50);
    }
    await page.evaluate(async () => {
      await document.fonts.ready;
    });
  };
}
