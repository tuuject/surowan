# Documentation screenshots (`*.shot.ts`)

Playwright suite that photographs the built Admin Panel for the documentation
site. It is a **separate Playwright entry** on purpose:

- `pnpm run admin:test:e2e` (`playwright.config.ts`, `e2e/**/*.e2e.ts`) and
  `pnpm test` (vitest) never pick these files up;
- `pnpm run docs:screenshots` (root, and the same script in this package) builds
  the SPA, installs the Chromium shell and runs `playwright.docs.config.ts`.

A run captures into a staging directory first; only a *passed*, complete,
validated run publishes to the docs site (the bundled reporter writes the
verdict the teardown reads):

```text
apps/admin-next/.docs-shots-staging/     # per-run staging (gitignored)
  <topic>/<state>.<locale>.light.png     # locale ∈ zh-CN | en
  manifest.json

apps/docs/content/public/screenshots/    # published output, committed
  <topic>/<state>.<locale>.light.png
  manifest.json                          # what each file shows + run metadata
```

The teardown validates the staged set with `checkScreenshotAssets` (both locale
PNGs, the catalog, no stray files, real PNGs) and replaces the public directory
only then. A failed run, a killed run or a focused run leaves the committed
images untouched; set `DOCS_SHOTS_ALLOW_INCOMPLETE=1` for a focused run and the
teardown reports the staging path instead of publishing.

## Run it

```bash
pnpm run docs:screenshots        # from the repo root: build + one capture per scenario and locale
```

The root script wraps `pnpm --filter surowan-admin-next run docs:screenshots`,
which builds `dist/`, installs the Chromium shell and runs the config. While
iterating on one area, run Playwright directly and allow an incomplete set
(otherwise the teardown refuses to publish and reports what is missing):

```bash
# bash
DOCS_SHOTS_ALLOW_INCOMPLETE=1 pnpm --filter surowan-admin-next exec playwright test --config playwright.docs.config.ts -g "models"

# PowerShell
$env:DOCS_SHOTS_ALLOW_INCOMPLETE='1'; pnpm --filter surowan-admin-next exec playwright test --config playwright.docs.config.ts -g "models"
```

A focused run writes only its own files into the staging directory and never
touches the published set; re-run the full command before committing.

## What each project does

`playwright.docs.config.ts` defines one project per documentation locale
(`zh-CN`, `en`). The project name **is** the locale:

- `seedLocale` → the E2E server boots with `E2E_SEED_LOCALE`, and
  `e2e/docs-locale.ts` seeds the chat title, persona, model nicknames, Playground
  rooms, memories and keychain so a Chinese UI never shows English fake content
  (or the reverse). Only the prose differs; ids, timestamps and states are the
  shared fixture's.
- the browser language, `localStorage['admin-language']` and
  `localStorage['admin-theme'] = 'light'` are written before the first
  navigation;
- Chromium only, 1440×1000 at DPR 1, UTC, reduced motion, no retries.
  Two settings columns are framed taller (1440×1320 for the entry gate,
  1440×1400 for image settings) so the switch, the credential row and the saved
  model fit one image instead of hiding each other behind the sticky save bar.

The server is the real `AdminServer` + temporary SQLite + Faux runtime from
`e2e/` (`server.ts`, `server-boot.ts`, `server-fixtures.ts`). The browser may
only talk to that loopback server: `docs-screenshots/fixtures.ts` aborts every
other origin.

Docs mode (`E2E_SEED_LOCALE`) changes the fixture in three ways beyond the
localized prose, all in `e2e/`:

- `server-docs.ts` adds the rows the shared fixture cannot carry: the second
  (group) Chat every per-Chat dialog needs, a failed run that is the newest of
  its own Conversation (the Resume shot), and a completed tool-using run with a
  send (the Tool calls and Reviews shots). The shared fixture's failed run stays
  normalized to completed for the healthy overview.
- `server-docs-image.ts` answers the OpenRouter image catalog and images
  endpoint in-process and `server-boot.ts` starts the real `ImageService` plus
  its worker, so the image pages render real records instead of `503`.
- specs that photograph live MCP state opt into `test.use({ mcpManager: true })`,
  which runs the stdio fixture and the unreachable HTTP endpoint.

## Add a scenario

1. Add an entry to `docs-screenshots/scenarios.ts` (the id is
   `<topic>/<state>`, e.g. `tuning/entry-gate`), with a one-line description,
   the target state and the doc pages that embed it. `pnpm run docs:verify`
   rejects a scenario that no page of a locale references, and a page whose
   image is missing or in the wrong locale.
2. Write the test in the matching `docs-screenshots/*.shot.ts` file (split by
   area, not one file per shot). Reach the state by really clicking, typing and
   saving — or with the real API where the UI is not the point — then read it
   back through the API or the rendered text.
3. Capture:

   ```ts
   await captureScreenshot(page, docLocale, 'tuning/entry-gate');
   await captureScreenshot(page, docLocale, 'first-bot/chat-allowlist', page.getByRole('main'));
   await captureScreenshot(page, docLocale, 'playground/release-result', 'viewport', { scrollTo: runs });
   ```

   Pass a `Locator` to shoot one card/dialog (it is clipped with a small white
   margin), `'page'` for a full page, or nothing for the viewport. Pass
   `{ scrollTo }` when the documented part is lower on a long page.
4. Add UI strings the spec looks up to `docs-screenshots/labels.ts`, copied
   verbatim from `src/locales/<locale>/`. Structural hooks
   (`[data-model-list]`, `#id`, `role="dialog"`) are preferred where they exist.
5. Run the full suite; both locale images must appear, and a human must look at
   them before they are committed.

Every test runs twice (once per project) and writes the file for its project's
locale. Use `test.use({ ... })` per file for server options (`signedIn: false`
for the login page, `passkeys: true` for the WebAuthn scenario). The first test
that needs the server starts it for the whole file, so a file shares one server:
order the tests so a config write (which leaves the fixture's known
`admin.port` restart entry pending) comes last, or move the scenario to its own
file.

## Determinism rules

- No dates, database ids or ports in file names; `manifest.json` stores the
  commit, Playwright/Chromium version, platform, viewport and DPR, never a
  timestamp.
- Time comes from the fixture or the live clock; never hard-code an absolute
  time that must stay "in the future" (the E2E fixture rule applies here too).
- `captureScreenshot` waits for `document.fonts.ready`, an empty toast stack and
  no route error, disables animations/transitions/carets with an injected
  stylesheet and captures with `animations: 'disabled'`. Do not add sleeps to
  compensate; wait for the target text or data instead.
- Never edit the DOM to produce data. The one injected stylesheet is cosmetic
  (still frames, caret).
- `captureScreenshot` rejects an id outside `scenarios.ts`, a second capture of
  the same `(id, locale)` in one worker, and a `scrollTo` target that does not
  fit the viewport with its margin.
- The manifest records the source commit plus `worktree_dirty`: a local run
  builds the working tree, so the commit alone would misattribute the images.
- Regenerated PNGs are not byte-identical: the panel prints live values (the
  Telegram "since" time, the overview "generated at", API-key and passkey
  creation times, random key prefixes). That churn is accepted; images are not
  pixel-gated. Names, ids and the manifest are stable.

## Local image page comparisons

For local image UI acceptance without publishing docs assets, run:

```sh
E2E_SEED_LOCALE=zh-CN pnpm run admin:dev:mock
# In a separate terminal:
node apps/admin-next/docs-screenshots/image-admin-qa.mjs before http://127.0.0.1:5273 http://127.0.0.1:PORT /tmp/surowan-image-qa
# Restart the mock on the edited revision and use its newly printed backend port:
node apps/admin-next/docs-screenshots/image-admin-qa.mjs after http://127.0.0.1:5273 http://127.0.0.1:PORT /tmp/surowan-image-qa
```

Pass the frontend and backend URLs printed by the mock server. Use the same
local fixture and viewport matrix for both revisions. This captures both image
asset tabs, generation history and task details at 1440 × 1000 and 390 × 844 in
light and dark. The after run also captures both grids and prompt editing.
Files go to `<output>/before/` or `<output>/after/` (default output is
`surowan-image-qa` in the system temp directory). Optionally pass a UI locale
(e.g. `en`) and a Koi palette (e.g. `rose`) after the output directory.
Set `IMAGE_QA_FORCE_PREVIEW_FAILURE=1` on an after run to fail one fixture
thumbnail and capture the original-image fallback. Use a separate output
directory if keeping both runs.

## Local Playground page comparisons and demo recording

The Playground has its own acceptance script, for comparing two revisions and
for recording the main flow without publishing docs assets:

```sh
E2E_SEED_LOCALE=zh-CN pnpm run admin:dev:mock
# In a separate terminal, with the two loopback URLs printed by the mock:
node apps/admin-next/docs-screenshots/playground-qa.mjs before http://127.0.0.1:5273 http://127.0.0.1:PORT /tmp/surowan-playground-qa
# Restart the mock on the edited revision and use its newly printed backend port:
node apps/admin-next/docs-screenshots/playground-qa.mjs after http://127.0.0.1:5273 http://127.0.0.1:PORT /tmp/surowan-playground-qa
node apps/admin-next/docs-screenshots/playground-qa.mjs record http://127.0.0.1:5273 http://127.0.0.1:PORT /tmp/surowan-playground-qa
```

`before` and `after` seed two rooms through the HTTP API and the fixture's
`/playground-model`: one with two held messages and one with a completed run and
its bot reply. They capture no room selected, held messages, the release result
with the run inspector, room settings, and on the phone the rail and inspector
drawers, at 1440 × 1000 and 390 × 844 in light and dark. Files go to
`<output>/<phase>/` (default output is `surowan-playground-qa` in the system
temp directory). `record` creates a fresh room, then drives adding a member,
sending two messages, releasing, waiting for the reply, opening its run, jumping
to the message and replying to it; it writes `playground-flow.webm` under
`<output>/record/`. Optionally pass a UI locale (e.g. `en`) and a Koi palette
(e.g. `rose`) after the output directory; the script only talks to the two
loopback origins and never touches the checkout.

## Local Harness page comparisons

The Harness tuning page has a capture script for comparing two revisions of its
settings groups:

```sh
E2E_SEED_LOCALE=zh-CN pnpm run admin:dev:mock
# In a separate terminal, with the two loopback URLs printed by the mock:
node apps/admin-next/docs-screenshots/harness-qa.mjs before http://127.0.0.1:5273 http://127.0.0.1:PORT /tmp/surowan-harness-qa
# Restart the mock on the edited revision and use its newly printed backend port:
node apps/admin-next/docs-screenshots/harness-qa.mjs after http://127.0.0.1:5273 http://127.0.0.1:PORT /tmp/surowan-harness-qa zh-CN end_invocation_enabled
```

Each run captures every group card (`budget`, `send`, `rateLimits`, `context`,
`proactiveReply`) as an element screenshot at 1440 × 1000 and 390 × 844 in
light and dark, to `<output>/<phase>/<group>.<device>.<theme>.<locale>.png`
(default output is `surowan-harness-qa` in the system temp directory), so the
same file names pair `before/` with `after/`. The optional arguments after the
output directory are a UI locale and a boolean field key: the script then flips
that switch, without saving, and adds a `<group>-toggled` shot. It only reads
the page and talks to the two loopback origins.

## Local SectionedPage comparisons

The settings pages that share the `components/sectioned-page` skeleton (Harness, the
Telegram and Discord connection forms, the entry gate, image settings, Settings, Developer,
web search and the single-section Preferences control) are checked with
`sectioned-page-qa.mjs`:

```sh
E2E_SEED_LOCALE=zh-CN pnpm run admin:dev:mock
# In a separate terminal, with the two loopback URLs printed by the mock:
node apps/admin-next/docs-screenshots/sectioned-page-qa.mjs before http://127.0.0.1:5273 http://127.0.0.1:PORT ~/.cache/surowan-qa/admin-sectioned-page
# Restart the mock on the edited revision and use its newly printed backend port:
node apps/admin-next/docs-screenshots/sectioned-page-qa.mjs after http://127.0.0.1:5273 http://127.0.0.1:PORT ~/.cache/surowan-qa/admin-sectioned-page
node apps/admin-next/docs-screenshots/sectioned-page-qa.mjs compare ~/.cache/surowan-qa/admin-sectioned-page
```

Each run photographs every page as a full page at 1440 × 1000 and 390 × 844 in light and
dark (`<output>/<phase>/page-<page>.<device>.<theme>.zh-CN.png`, default output
`~/.cache/surowan-qa/admin-sectioned-page`), then four interaction scenes on Harness: an
unsaved change (the section mark and the floating bar), an invalid value (the error mark), a
wide jump to the last section, and the phone's open section dropdown. `compare` puts each
before/after pair side by side in `<output>/compare/`. It only reads the pages and talks to
the two loopback origins; the same stdin note as above applies to the background mock.

The same skeleton's interactions are recorded with `sectioned-page-flows.mjs`, one video per
flow plus a still of every state and `note` lines for what each step saw:

```sh
E2E_SEED_LOCALE=zh-CN pnpm run admin:dev:mock
# In a separate terminal, with the two loopback URLs printed by the mock:
node apps/admin-next/docs-screenshots/sectioned-page-flows.mjs http://127.0.0.1:5273 http://127.0.0.1:PORT ~/.cache/surowan-qa/admin-sectioned-page [flow ...]
```

Flows live in `sectioned-page-flows/` (`harness.mjs`, `layout.mjs`, `pages.mjs`; the shared
helpers are in `kit.mjs`): `harness-edit` (dirty, invalid, discard, save, restore),
`harness-nav` (jump, focus, lock release, the bottom, Tab into a section), `tab-clearance`
(Tab through a short Telegram page, logging any control the sticky dropdown or the bar
covers), `phone-menu` (the stacked dropdown on a phone), `image-settings-unmount` (a section
that disappears under a jump), `search-settings` (add an engine, a 500, a 409),
`independent-pages` (Settings and Developer), `edge-cases` (repeated clicks, a long value,
double save, Back/Forward) and `dark-tour` (every page once). Files go to
`<output>/flows/<flow>.webm` and `<output>/flows/<flow>.<step>.png`. `FLOW_LOCALE=en`,
`FLOW_VIEWPORT=phone` and `FLOW_THEME=dark` rerun them in another language, size or theme,
under a suffixed name. The flows that write put the fixture back; the search flow adds an
engine and removes it again.

## Local Discord page comparisons and flow recordings

The Discord host has two acceptance scripts. Both talk to the mock started with
`E2E_DISCORD=1`, which adds a Discord section, the stored side of two channels
(messages with Snowflakes, a run, a context, a memo, a group memory, an alarm, a
dictionary entry) and a Telegram chat with the same digits as a channel, with a message and a run of its
own so a list that mixed the two hosts shows (`e2e/server-discord.ts`). The default fixture and the docs suite never see those rows.

```sh
E2E_DISCORD=1 E2E_SEED_LOCALE=zh-CN pnpm run admin:dev:mock
# In a separate terminal, with the two loopback URLs printed by the mock:
node apps/admin-next/docs-screenshots/discord-qa.mjs after http://127.0.0.1:5273 http://127.0.0.1:PORT /tmp/surowan-discord-qa zh-CN
node apps/admin-next/docs-screenshots/discord-qa.mjs compare /tmp/surowan-discord-qa
node apps/admin-next/docs-screenshots/discord-flows.mjs http://127.0.0.1:5273 http://127.0.0.1:PORT /tmp/surowan-discord-qa [flow ...]
```

- `discord-qa.mjs` photographs every page that names a chat plus the Discord pages
  at 1440 × 1000 and 390 × 844 in light and dark, to
  `<output>/<phase>/<scenario>.<device>.<theme>.<locale>.png`. For a `before` run, start the mock of the
  revision to compare against (a detached worktree of the merge base, with its own `pnpm install`; the
  scenarios marked `since: 'after'` are skipped) and run `before` first; `compare` pairs the two folders
  into one side-by-side image per name. The Vite port is fixed at 5273, so only one mock runs at a time.
  Start each phase on a freshly started mock and run the captures **before** the flows: a configuration write
  leaves the fixture's `admin.port` restart entry pending (a banner on every page), and a token flow clears the
  token while the hook still reports a connected bot. The capture refuses a mock in either state. The sidebar
  rows are in the desktop `chats` shot (Telegram > Chats) and the `chats-discord` shot (Discord > Channels).
  Pages are photographed once their lists have loaded (`discord-flows/settle.mjs`), never on `networkidle`:
  the Invocations list holds an `EventSource` open, so the network never idles there.
- `discord-flows.mjs` records one video per flow (`<output>/flows/<flow>.webm`, plus a still per step):
  `token`, `mixed-save`, `statuses` and `chats` are the main flows, the others (`token-edge`,
  `chat-validation`, `host-filter`, `details-discord`, ...) walk the unhappy paths and print what they saw as `note` lines.
  New flows go into `discord-flows/{connection,chats,pages}.mjs`; `kit.mjs` holds the shared helpers (look rows
  up with `discordIds`, never by a number SQLite happened to assign; flows that change the seeded token or
  timing call `restoreSeededConnection`, flows that add channels run inside `withChannels`).
  `FLOW_LOCALE`, `FLOW_VIEWPORT=phone` and `FLOW_THEME=dark` rerun the same flows in another language, size or theme.
  The flows that save a token leave orphaned keychain entries behind (`discord`, `discord-2`, ...); delete
  them from the Keychain page when you keep the mock running.

## Local navigation comparisons

A regrouping or a renamed navigation entry is checked with the sidebar fully
expanded:

```sh
E2E_SEED_LOCALE=zh-CN pnpm run admin:dev:mock
# In a separate terminal, with the two loopback URLs printed by the mock:
node apps/admin-next/docs-screenshots/nav-qa.mjs before http://127.0.0.1:5273 http://127.0.0.1:PORT /tmp/surowan-nav-qa
# Restart the mock on the edited revision and use its newly printed backend port:
node apps/admin-next/docs-screenshots/nav-qa.mjs after http://127.0.0.1:5273 http://127.0.0.1:PORT /tmp/surowan-nav-qa
node apps/admin-next/docs-screenshots/nav-qa.mjs compare /tmp/surowan-nav-qa
```

Each run opens every group and photographs the desktop sidebar on a 1440 × 2000
viewport in light and dark, to
`<output>/<phase>/sidebar-expanded.<theme>.<locale>.png` (default output is
`surowan-nav-qa` in the system temp directory). Locales default to `zh-CN,en`;
pass a comma-separated list after the output directory for others. `compare`
puts each before/after pair side by side under `<output>/compare/`.

## Local language comparisons

A change to the language list or to the stored-language fallback is checked the
same way, with `language-qa.mjs` taking the shots and `nav-qa.mjs compare`
pairing them:

```sh
E2E_SEED_LOCALE=zh-CN pnpm run admin:dev:mock
node apps/admin-next/docs-screenshots/language-qa.mjs before http://127.0.0.1:5273 http://127.0.0.1:PORT /tmp/surowan-language-qa
# Restart the mock on the edited revision and use its newly printed backend port:
node apps/admin-next/docs-screenshots/language-qa.mjs after http://127.0.0.1:5273 http://127.0.0.1:PORT /tmp/surowan-language-qa
node apps/admin-next/docs-screenshots/nav-qa.mjs compare /tmp/surowan-language-qa
```

Each run photographs a light 1440 × 900 viewport: the header language menu open
in every panel language (`language-menu.<locale>.png`) and the landing page of a
browser whose stored `admin-language` is a retired language
(`stored.de-DE.png`, `stored.ar.png`).

## Local trigger keyword comparisons and QA recordings

The per-Chat keyword editor (the participation dialog) and the global
「触发关键词」 sections of the unified Telegram and Discord connection forms (each
page has one save bar covering all sections) are checked against the
Discord-enabled docs fixture:

```sh
E2E_DISCORD=1 E2E_SEED_LOCALE=zh-CN pnpm run admin:dev:mock
# In a separate terminal, with the two loopback URLs printed by the mock:
node apps/admin-next/docs-screenshots/keyword-flows.mjs http://127.0.0.1:5273 http://127.0.0.1:PORT /tmp/surowan-keywords/before
# Restart the mock on the edited revision and use its newly printed backend port:
node apps/admin-next/docs-screenshots/keyword-flows.mjs http://127.0.0.1:5273 http://127.0.0.1:PORT /tmp/surowan-keywords/after
node apps/admin-next/docs-screenshots/keyword-qa.mjs http://127.0.0.1:5273 http://127.0.0.1:PORT /tmp/surowan-keywords/qa [flow ...]
```

- `keyword-flows.mjs` takes one still per scene (`<output>/<scene>.png`): both
  host pages, the Telegram allowlist with the group row expanded, the group's
  dialog as it opens and in custom periods, and the `releases` channel's
  dialog. Selectors match by pattern, so the same script photographs a revision
  whose labels differ; files pair up by name across `before/` and `after/`.
- `keyword-qa.mjs` records one video per flow (`<output>/flows/<flow>.webm`,
  plus a still per step and `note` lines): per-Chat edits, explicit-only modes,
  the global panels, a conflicting save, and edge cases (long and many keywords,
  390 px width, cancel, double save). Flows live in `keyword-qa/`. Every flow
  puts the seeded participation back when it ends.

Run in the background (for example by an agent), the mock needs a stdin that
stays open, such as `sleep infinity | pnpm run admin:dev:mock`: the fixture
shuts down on end of input and deletes its temporary directory, which then
fails boot with `ENOENT … config.jsonc`.

## Local Admin UI acceptance captures

`ui-capture.mjs` photographs a running panel origin (built SPA and the E2E
fixture on one port). Scenes live in `ui-capture-scenes.mjs`. Start the
fixture with a domain origin so Passkeys and MCP OAuth are on:

```sh
pnpm --filter surowan-admin-next run build
E2E_PASSKEYS=1 node apps/admin-next/e2e/server.ts
# Then, from apps/admin-next, with the printed localhost origin:
node docs-screenshots/ui-capture.mjs before http://localhost:PORT [out]
node docs-screenshots/ui-capture.mjs after  http://localhost:PORT [out]
node docs-screenshots/ui-capture.mjs compare [out]
node docs-screenshots/ui-capture.mjs record http://localhost:PORT [out]
```

Default output is `surowan-ui-capture` in the system temp directory. Files are
`<phase>/<scene>.<desktop|mobile>.<light|dark>.png`.

`UI_CAPTURE_LANGUAGE=<lang>` captures another panel language with the same
`before/`/`after/` layout; the file names do not carry the language, so give it
its own output directory. The image-generation scenes look up Chinese labels,
so pass `UI_CAPTURE_ONLY=<prefix>` to run only the scenes that match the
language (a scene marked `afterOnly` is skipped in the `before` phase).

## Local Prompts page comparisons

`prompts-qa.mjs` photographs `/prompts` against the mock server, light and
dark, in the locales given (default `zh-CN,en`):

```sh
E2E_SEED_LOCALE=zh-CN pnpm run admin:dev:mock
# In a separate terminal, with the two loopback URLs printed by the mock:
node apps/admin-next/docs-screenshots/prompts-qa.mjs before http://127.0.0.1:5273 http://127.0.0.1:PORT ~/.cache/surowan-qa/prompts
node apps/admin-next/docs-screenshots/prompts-qa.mjs after  http://127.0.0.1:5273 http://127.0.0.1:PORT ~/.cache/surowan-qa/prompts
node apps/admin-next/docs-screenshots/prompts-qa.mjs compare ~/.cache/surowan-qa/prompts
```

Scenes (`<output>/<phase>/<scene>.<theme>.<locale>.png`): the global scope and
the first Chat scope as full pages at 1456×804, the global scope at 390×844,
and four scenes only the `after` phase takes because the baseline lacks them
(`AFTER_ONLY`): the 「插入变量」 menu open; the editor after inserting
`{{ agent.nickname }}` at the start of the text (the scene fails unless the
token lands at the caret and the editor keeps focus); the whole text wrapped
in a `{{#ctx.is_group}}…{{/ctx.is_group}}` section (fails unless the wrap is
exact and the editor keeps focus); and, last, the Warnings page as a full page
after saving the global prompt with an unknown `{{ agent.nick }}`. That last
scene saves through the mock and restores the original text afterwards, even
on failure, but each save adds a prompt version, so start a fresh mock before
a second run or the version labels in the earlier scenes drift. `compare` puts
each before/after pair side by side in `<output>/compare/`. The same stdin
note as above applies when the mock runs in the background.

## What the screenshots do not prove

They show the real panel rendering real `AdminServer` data for a fixture
deployment. They are **not** evidence that:

- a real Provider or model connection works (every model call stays on the
  loopback fixture, which is also why the Providers page shows a loopback URL on
  purpose outside the shots);
- a real image vendor works: the catalog, the generation call and the return
  image are answered by `e2e/server-docs-image.ts`;
- Telegram delivers or receives anything (the connection state comes from a
  fixture hook; this process runs no live connection manager);
- a real one-time code, pairing code, API key plaintext, passkey or Cookie was
  used. None of those are captured, and the login shot never mints a code.

Screenshots are committed assets: a human reviews the PNGs (right language, no
English placeholder text in a Chinese panel or the reverse, the intended state
visible) before they are added to the repository.
