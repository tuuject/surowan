/**
 * Local Playground acceptance captures and a demo recording. This is not a
 * browser test and never publishes docs assets: point it at the two loopback
 * URLs printed by `E2E_SEED_LOCALE=... pnpm run admin:dev:mock`.
 *
 *   node docs-screenshots/playground-qa.mjs <before|after|record> <frontend> <backend> [outputDir] [locale] [palette]
 *
 * `before` and `after` capture the same states from two revisions; `record`
 * drives one short desktop flow into a webm video. The mock starts from a fresh
 * temporary database, so the fixture's seeded rooms exist exactly once.
 */
import { strict as assert } from 'node:assert';
import { randomUUID } from 'node:crypto';
import { mkdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { chromium, expect } from '@playwright/test';
import { resources } from '../src/locales/resources.ts';

const [phase, frontend, backend, output = join(tmpdir(), 'surowan-playground-qa'), language = 'zh-CN', palette] =
  process.argv.slice(2);

function loopbackOrigin(value) {
  const url = new URL(value);
  assert(url.protocol === 'http:' && url.hostname === '127.0.0.1', 'Use only the local admin:dev:mock fixture');
  return url.origin;
}

assert(phase === 'before' || phase === 'after' || phase === 'record', 'Choose before, after or record');
assert(Object.hasOwn(resources, language), 'Choose zh-CN, en, de-DE or ar');
const baseURL = loopbackOrigin(frontend);
const fixtureURL = loopbackOrigin(backend);
const t = resources[language].translation;
const pg = t.playground;
const viewports = { desktop: { width: 1440, height: 1000 }, phone: { width: 390, height: 844 } };
const copy = {
  'zh-CN': {
    heldRoom: '待放行演示',
    resultRoom: '运行结果演示',
    recordRoom: '流程演示',
    member: '阿泽',
    reply: '好呀，我用轻松一点的语气写一版，先给你看开头两句。',
    first: '今晚要发的版本说明，帮我起个舒服一点的语气。',
    second: '再记一条：周五之前都不用回复。',
    followUp: '收到，我先把开头两句润一下。',
  },
  en: {
    heldRoom: 'Held demo',
    resultRoom: 'Run result',
    recordRoom: 'Flow demo',
    member: 'Bo',
    reply: "Sure — here's a lighter take. The first two lines are ready for you to read.",
    first: "Help me find a friendlier tone for tonight's release note.",
    second: 'One more for the archive: nothing to answer before Friday.',
    followUp: 'Got it, I will soften the first two lines.',
  },
  'de-DE': {
    heldRoom: 'Halten-Demo',
    resultRoom: 'Lauf-Ergebnis',
    recordRoom: 'Ablauf-Demo',
    member: 'Bo',
    reply: 'Gern, hier ist eine leichtere Version. Die ersten zwei Zeilen kannst du schon lesen.',
    first: 'Hilf mir, den Ton der heutigen Versionsnotiz freundlicher zu machen.',
    second: 'Noch etwas fürs Archiv: vor Freitag muss nichts beantwortet werden.',
    followUp: 'Verstanden, ich entschärfe die ersten zwei Zeilen.',
  },
  ar: {
    heldRoom: 'عرض الاحتجاز',
    resultRoom: 'نتيجة التشغيل',
    recordRoom: 'عرض المسار',
    member: 'بو',
    reply: 'بالتأكيد، هذه صيغة أخف. أول سطرين جاهزان للقراءة.',
    first: 'ساعدني في جعل نبرة ملاحظات الإصدار الليلة ألطف.',
    second: 'ملاحظة أخرى للأرشيف: لا شيء يحتاج ردًا قبل الجمعة.',
    followUp: 'فهمت، سأخفف أول سطرين.',
  },
}[language];

const template = (value, vars) => value.replace(/\{\{(\w+)\}\}/g, (_, key) => String(vars[key] ?? ''));
const headers = { origin: baseURL };
const clock = new Date();

async function api(response) {
  const result = await response;
  assert(result.ok(), `${result.url()} → ${String(result.status())}: ${await result.text()}`);
  return result.json();
}

async function signIn(context) {
  const pairing = await fetch(new URL('/__e2e/pairing-create?purpose=web&ttl=300', fixtureURL), { method: 'POST' });
  assert(pairing.ok, 'Could not mint a pairing code');
  const { code } = await pairing.json();
  const response = await context.request.post('/api/auth/pairing', { data: { code } });
  assert(response.ok(), `Pairing failed with ${String(response.status())}`);
}

async function createRoom(request, title, withMember) {
  const members = withMember ? [{ name: copy.member }] : [];
  const { room } = await api(
    request.post('/api/playground/rooms', {
      headers,
      data: { title, members, request_key: `qa-room-${randomUUID()}` },
    }),
  );
  const detail = await api(request.get(`/api/playground/rooms/${room.id}`));
  return { room: detail.room, members: detail.participants.filter((member) => !member.is_bot) };
}

async function submit(request, roomId, senderId, text) {
  await api(
    request.post(`/api/playground/rooms/${roomId}/messages`, {
      headers,
      data: { request_key: `qa-message-${randomUUID()}`, sender_id: senderId, text },
    }),
  );
}

async function setModel() {
  const response = await fetch(new URL('/__e2e/playground-model', fixtureURL), {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ steps: [{ send: copy.reply }] }),
  });
  assert(response.ok, `Setting the fake model failed with ${String(response.status)}`);
}

async function waitForReply(request, roomId) {
  const deadline = Date.now() + 30_000;
  for (;;) {
    const page = await api(request.get(`/api/playground/rooms/${roomId}/messages?limit=20`));
    if (page.items.some((item) => item.text === copy.reply)) {
      return;
    }
    assert(Date.now() < deadline, 'The scripted bot reply did not arrive');
    await new Promise((resolve) => setTimeout(resolve, 500));
  }
}

async function seed(request) {
  const held = await createRoom(request, copy.heldRoom, true);
  const sender = held.members[0]?.id;
  assert(sender, 'The seeded room has no human member');
  await submit(request, held.room.id, sender, copy.first);
  await submit(request, held.room.id, sender, copy.second);

  const result = await createRoom(request, copy.resultRoom, true);
  const resultSender = result.members[0]?.id;
  assert(resultSender, 'The result room has no human member');
  await submit(request, result.room.id, resultSender, copy.first);
  await setModel();
  const beforeRelease = await api(request.get(`/api/playground/rooms/${result.room.id}`));
  const release = await api(
    request.post(`/api/playground/rooms/${result.room.id}/releases`, {
      headers,
      data: {
        request_key: `qa-release-${randomUUID()}`,
        revision: beforeRelease.room.revision,
        through_seq: beforeRelease.room.latest_input_seq,
      },
    }),
  );
  assert(release.invocation_id, 'The result room release did not start a run');
  await waitForReply(request, result.room.id);
  const invocations = await api(request.get(`/api/playground/rooms/${result.room.id}/invocations?limit=1&offset=0`));
  return { held, result, runId: invocations.items[0]?.id ?? release.invocation_id };
}

async function newPage(browser, storageState, viewport, colorScheme, options = {}) {
  const context = await browser.newContext({
    baseURL,
    timezoneId: 'UTC',
    viewport,
    colorScheme,
    locale: language,
    reducedMotion: options.motion === 'full' ? 'no-preference' : 'reduce',
    storageState,
    ...(options.video === undefined ? {} : { recordVideo: { dir: options.video, size: viewport } }),
  });
  await context.addInitScript(
    ({ language, colorScheme, palette }) => {
      localStorage.setItem('admin-language', language);
      localStorage.setItem('admin-theme', colorScheme);
      if (palette) {
        document.addEventListener(
          'DOMContentLoaded',
          () => {
            document.documentElement.dataset.palette = palette;
          },
          { once: true },
        );
      }
    },
    { language, colorScheme, palette },
  );
  const page = await context.newPage();
  if (options.fixedClock !== false) {
    await page.clock.setFixedTime(clock);
  }
  return { context, page };
}

async function ready(page) {
  await expect(page.locator('main h1')).toBeVisible();
  await expect(page.locator('[data-route-error]')).toHaveCount(0);
  await page.evaluate(async () => {
    await document.fonts.ready;
  });
}

async function shot(page, file) {
  await page.screenshot({ path: file });
}

const root = join(output, phase);
await mkdir(root, { recursive: true });
const browser = await chromium.launch();
try {
  const setupContext = await browser.newContext({ baseURL });
  await signIn(setupContext);
  const storageState = await setupContext.storageState();
  const seeded = phase === 'record' ? null : await seed(setupContext.request);
  await setupContext.close();

  if (phase === 'record') {
    const videoDir = join(root, 'video');
    await mkdir(videoDir, { recursive: true });
    const { context, page } = await newPage(browser, storageState, viewports.desktop, 'light', {
      motion: 'full',
      video: videoDir,
      fixedClock: false,
    });
    const created = await createRoom(page.request, copy.recordRoom, false);
    await page.goto(`/playground?room=${created.room.id}`);
    await ready(page);
    await page.waitForTimeout(700);
    const add = page.getByRole('button', { name: pg.members.add, exact: true }).first();
    await add.waitFor();
    await page.waitForTimeout(500);
    await add.click();
    const dialog = page.getByRole('dialog');
    await dialog.getByLabel(pg.members.name).fill(copy.member);
    await page.waitForTimeout(400);
    await dialog.getByRole('button', { name: pg.members.add, exact: true }).click();
    await page.waitForTimeout(1200);
    const composer = page.getByRole('textbox', { name: pg.composer.message, exact: true });
    await composer.fill(copy.first);
    await page.waitForTimeout(350);
    await composer.press('Enter');
    await page.waitForTimeout(700);
    await composer.fill(copy.second);
    await page.waitForTimeout(350);
    await page.getByRole('button', { name: pg.composer.send, exact: true }).click();
    await page.waitForTimeout(1200);
    await setModel();
    await page.getByRole('button', { name: template(pg.room.release, { count: 2 }), exact: true }).click();
    await page.getByText(copy.reply, { exact: true }).waitFor({ timeout: 30_000 });
    await page.waitForTimeout(900);
    await page.getByText(copy.reply, { exact: true }).hover();
    await page.getByRole('button', { name: pg.timeline.viewRun, exact: true }).last().click();
    await page.waitForTimeout(700);
    await page.getByText(pg.inspector.sends, { exact: true }).click();
    await page.waitForTimeout(400);
    await page.getByRole('button', { name: pg.timeline.jumpToMessage, exact: true }).first().click();
    await page.waitForTimeout(900);
    await page.getByText(copy.reply, { exact: true }).hover();
    await page.getByRole('button', { name: pg.timeline.reply, exact: true }).last().click();
    await page.waitForTimeout(400);
    await composer.fill(copy.followUp);
    await page.waitForTimeout(400);
    await page.getByRole('button', { name: pg.composer.send, exact: true }).click();
    await page.waitForTimeout(2600);
    const video = page.video();
    await page.close();
    await context.close();
    assert(video, 'The recording context produced no video');
    const target = join(root, 'playground-flow.webm');
    await video.saveAs(target);
    await rm(videoDir, { recursive: true, force: true });
    console.log(`recorded ${target}`);
  } else {
    const noRoom = async (page) => {
      await page.goto('/playground');
      await ready(page);
    };
    const held = async (page) => {
      await page.goto(`/playground?room=${seeded.held.room.id}`);
      await ready(page);
      await page.getByText(copy.second, { exact: true }).waitFor();
    };
    const result = async (page) => {
      await page.goto(`/playground?room=${seeded.result.room.id}`);
      await ready(page);
      await page.getByText(copy.reply, { exact: true }).waitFor();
      if ((page.viewportSize()?.width ?? 0) >= 1280) {
        await page.getByText(pg.inspector.heading, { exact: true }).waitFor();
      }
    };
    const settings = async (page, viewport) => {
      await result(page);
      if (viewport.width < 1024) {
        await page.getByRole('button', { name: pg.rooms.open, exact: true }).click();
        await page.waitForTimeout(300);
      }
      await page.getByRole('button', { name: pg.room.settings, exact: true }).click();
      await page.getByRole('dialog').waitFor();
      await page.waitForTimeout(300);
    };
    const railDrawer = async (page) => {
      await result(page);
      await page.getByRole('button', { name: pg.rooms.open, exact: true }).click();
      await page.waitForTimeout(300);
    };
    const inspectorDrawer = async (page) => {
      await result(page);
      await page.getByRole('button', { name: pg.inspector.heading, exact: true }).click();
      await page.waitForTimeout(300);
    };

    for (const [device, viewport] of Object.entries(viewports)) {
      for (const scheme of ['light', 'dark']) {
        const states =
          device === 'desktop'
            ? [
                ['no-room', noRoom],
                ['held', held],
                ['release-result', result],
                ['settings', (page) => settings(page, viewport)],
              ]
            : [
                ['no-room', noRoom],
                ['held', held],
                ['release-result', result],
                ['rail-drawer', railDrawer],
                ['inspector-drawer', inspectorDrawer],
                ['settings', (page) => settings(page, viewport)],
              ];
        for (const [name, open] of states) {
          const { context, page } = await newPage(browser, storageState, viewport, scheme);
          await open(page);
          await ready(page);
          await expect(page.locator('html')).toHaveAttribute('data-theme', scheme);
          if (palette) {
            await expect(page.locator('html')).toHaveAttribute('data-palette', palette);
          }
          await shot(page, join(root, `${name}.${device}.${scheme}.${language}.png`));
          await context.close();
        }
      }
    }
    console.log(`captured ${phase} screenshots in ${root}`);
  }
} finally {
  await browser.close();
}
