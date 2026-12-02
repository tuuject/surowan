/**
 * Local image-admin acceptance captures, not browser tests or published docs shots.
 * Reuses the real mock server and its docs image upstream. Pass the mock's two
 * loopback URLs to shoot either revision without writing into the checkout.
 */
import { strict as assert } from 'node:assert';
import { randomUUID } from 'node:crypto';
import { mkdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { chromium, expect } from '@playwright/test';
import { docsIllustration } from '../e2e/server-docs-image.ts';
import { resources } from '../src/locales/resources.ts';

const [phase, frontend, backend, output = join(tmpdir(), 'surowan-image-qa'), language = 'zh-CN', palette] =
  process.argv.slice(2);

function loopbackOrigin(value) {
  const url = new URL(value);
  assert(url.protocol === 'http:' && url.hostname === '127.0.0.1', 'Use only the local admin:dev:mock fixture');
  return url.origin;
}

assert(phase === 'before' || phase === 'after', 'Choose before or after');
assert(Object.hasOwn(resources, language), 'Choose zh-CN, en, de-DE or ar');
const baseURL = loopbackOrigin(frontend);
const fixtureURL = loopbackOrigin(backend);
const { image, invocations } = resources[language].translation;
const labels = { images: image.assets.tabImages, edit: image.assets.edit, ...image.gallery };
const headers = { origin: baseURL };
const clock = new Date();
const forcePreviewFailure = phase === 'after' && process.env.IMAGE_QA_FORCE_PREVIEW_FAILURE === '1';

async function api(response) {
  const result = await response;
  assert(result.ok(), await result.text());
  return result.json();
}

async function signIn(page) {
  const response = await fetch(new URL('/__e2e/pairing-create?purpose=web&ttl=300', fixtureURL), { method: 'POST' });
  assert(response.ok);
  const { code } = await response.json();
  await page.goto('/');
  await page.getByTestId('auth-switch-to-code').click();
  await page.locator('input[autocomplete="one-time-code"]').fill(code);
  await page.locator('button[type="submit"]').click();
  await expect(page.getByRole('main')).toBeVisible();
}

async function findByName(request, resource, name) {
  const limit = 30;
  for (let offset = 0; ; offset += limit) {
    const query = new URLSearchParams({ q: name, limit: String(limit), offset: String(offset) });
    const { items, total } = await api(request.get(`/api/image/${resource}?${query}`));
    const found = items.find((item) => item.name === name);
    if (found !== undefined || items.length === 0 || offset + items.length >= total) {
      return found;
    }
  }
}

async function seed(request) {
  const config = await api(request.get('/api/image/config'));
  assert(
    Array.isArray(config.models) && config.models.length > 0,
    'The mock has no image model. Start it with E2E_SEED_LOCALE=zh-CN pnpm run admin:dev:mock.',
  );
  const [model] = config.models;
  const titles = ['落日山谷', '薄雾与远山', '漫过山脊的霞光和层层叠叠的云海'];
  const illustration = await docsIllustration();
  const images = [];
  for (const name of titles) {
    const asset =
      (await findByName(request, 'images', name)) ??
      (await api(
        request.post('/api/image/images', {
          headers,
          data: { name, base64: illustration, mime: 'image/png', description: '山景参考图', category: '风景' },
        }),
      ));
    images.push(asset);
  }
  await api(
    request.put(`/api/image/images/${images[0].id}`, { headers, data: { keywords: '远山, 水彩', agentVisible: true } }),
  );
  const captureId = randomUUID();
  await seedPrompt('群山与晚霞', '景色', '绵延的山脊与粉色晚霞。');
  const prompt = await seedPrompt('柔和的插画风格', '风格', '柔和的水彩插画，低饱和度，边缘自然晕开。');

  async function seedPrompt(name, category, body) {
    const existing = await findByName(request, 'prompts', name);
    const { items: firstPage } = await api(request.get('/api/image/prompts?limit=20'));
    const matches = firstPage.filter((item) => item.name === name);
    if (existing && matches.length === 1 && matches[0].id === existing.id) {
      return existing;
    }
    // The prompt table starts on page one; an older or ambiguous asset cannot anchor this capture.
    return await api(
      request.post('/api/image/prompts', {
        headers,
        data: { name: existing ? `${name} ${captureId.slice(0, 8)}` : name, category, body },
      }),
    );
  }

  const records = [];
  for (const [index, name] of titles.entries()) {
    const { generation } = await api(
      request.post('/api/image/generations', {
        headers,
        data: {
          prompt:
            name +
            '，保留天空的层次和山脊的轮廓，画面中有柔和的暮光。{{image:' +
            images[index].id +
            '}}{{prompt:' +
            prompt.id +
            '}}',
          model_id: model.id,
          aspect_ratio: '16:9',
          output_size: '1K',
          output_count: 1,
          idempotency_key: `image-qa-${captureId}-${index}`,
        },
      }),
    );
    records.push(generation);
  }
  const [record] = records;
  for (const { id } of records) {
    await expect
      .poll(async () => (await api(request.get(`/api/image/generations/${id}`))).status, { timeout: 30_000 })
      .toBe('succeeded');
  }
  const {
    outputs: [generationOutput],
  } = await api(request.get(`/api/image/generations/${record.id}`));
  assert(generationOutput, 'The fixture generation has no output image');
  return { generationId: record.id, generationOutput, prompt, reference: images[0] };
}

const root = join(output, phase);
await mkdir(root, { recursive: true });
const browser = await chromium.launch();
try {
  const setup = await browser.newContext({ baseURL });
  const setupPage = await setup.newPage();
  await signIn(setupPage);
  const { generationId, generationOutput, prompt, reference } = await seed(setupPage.request);
  const storageState = await setup.storageState();
  await setup.close();
  const viewports = { desktop: { width: 1440, height: 1000 }, phone: { width: 390, height: 844 } };
  for (const [device, viewport] of Object.entries(viewports)) {
    for (const colorScheme of ['light', 'dark']) {
      const context = await browser.newContext({
        baseURL,
        timezoneId: 'UTC',
        viewport,
        colorScheme,
        locale: language,
        reducedMotion: 'reduce',
        storageState,
      });
      const original = `/api/image/images/${generationOutput.id}/content`;
      let forced = 0;
      await context.route('**/*', (route) => {
        const target = new URL(route.request().url());
        if (target.origin !== baseURL) {
          return route.abort();
        }
        if (forcePreviewFailure && target.pathname === original && target.search === '?variant=preview') {
          forced += 1;
          return route.fulfill({ status: 500, body: 'Fixture preview failure' });
        }
        return route.continue();
      });
      await context.addInitScript(
        ({ language, colorScheme, palette, phase }) => {
          localStorage.setItem('admin-language', language);
          localStorage.setItem('admin-theme', colorScheme);
          if (phase === 'before') {
            // Older revisions may have no view switch; select list on those that do.
            localStorage.setItem('admin-image-assets-view', 'list');
            localStorage.setItem('admin-image-generations-view', 'list');
          }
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
        { language, colorScheme, palette, phase },
      );
      const page = await context.newPage();
      await page.clock.setFixedTime(clock);
      const main = page.getByRole('main');
      const list = page.getByRole('tab', { name: labels.listView, exact: true });
      const grid = page.getByRole('tab', { name: labels.gridView, exact: true });
      async function selectList() {
        if (phase === 'after' || (await list.isVisible())) {
          await list.click();
          await expect(list).toHaveAttribute('aria-selected', 'true');
        }
      }

      function thumbnail(assetId, final = false) {
        const content = `/api/image/images/${assetId}/content`;
        if (phase === 'before' || (!final && forcePreviewFailure && assetId === generationOutput.id)) {
          return page.locator(`img[src="${content}"], img[src="${content}?variant=preview"]`);
        }
        const useOriginal = forcePreviewFailure && assetId === generationOutput.id;
        return page.locator(`img[src="${content}${useOriginal ? '' : '?variant=preview'}"]`);
      }

      async function shot(scene, ready, assetIds = []) {
        await expect(ready).toBeVisible();
        await expect(page.locator('[data-route-error]')).toHaveCount(0);
        await expect(page.locator('html')).toHaveAttribute('data-theme', colorScheme);
        if (palette) {
          await expect(page.locator('html')).toHaveAttribute('data-palette', palette);
        }
        await page.evaluate(async () => {
          await document.fonts.ready;
        });
        if (assetIds.length > 0) {
          for (const id of assetIds) {
            const candidate = main.locator(thumbnail(id)).first();
            await expect(candidate).toBeAttached();
            // The required image may be below the fold; load it without scrolling the screenshot.
            await candidate.evaluate((image) => {
              image.loading = 'eager';
            });
            const expected = main.locator(thumbnail(id, true)).first();
            await expect
              .poll(() =>
                expected.evaluate((image) => {
                  // A successful fallback mounts a new <img> with the original loading policy.
                  image.loading = 'eager';
                  return image.complete && image.naturalWidth > 0;
                }),
              )
              .toBe(true);
          }
          await expect
            .poll(() =>
              main.locator('img').evaluateAll((images) =>
                images.every((image) => {
                  const box = image.getBoundingClientRect();
                  const inFrame =
                    box.width > 0 &&
                    box.height > 0 &&
                    box.right > 0 &&
                    box.bottom > 0 &&
                    box.left < window.innerWidth &&
                    box.top < window.innerHeight &&
                    image.checkVisibility();
                  return !inFrame || (image.complete && image.naturalWidth > 0);
                }),
              ),
            )
            .toBe(true);
          await expect(main.getByText(image.gallery.previewUnavailable, { exact: true })).toHaveCount(0);
          await expect(main.getByText(image.detail.imageLoadFailed, { exact: true })).toHaveCount(0);
          await expect(main.locator('[data-image-preview-failed]')).toHaveCount(0);
        }
        const path = join(root, [scene, device, colorScheme, language, palette, 'png'].filter(Boolean).join('.'));
        await page.screenshot({ path, animations: 'disabled', caret: 'hide' });
        console.log(path);
      }

      await page.goto('/image-assets');
      const promptRow = main.getByRole('row').filter({ has: page.getByText(prompt.name, { exact: true }) });
      await shot('prompt-assets', promptRow);
      if (phase === 'after') {
        await promptRow.getByRole('button', { name: labels.edit, exact: true }).click();
        const dialog = page.getByRole('dialog');
        await expect(dialog.getByRole('textbox', { name: image.assets.columnName })).toHaveValue(prompt.name);
        await shot('prompt-edit', dialog.getByRole('switch'));
        await page.keyboard.press('Escape');
        await expect(dialog).not.toBeVisible();
      }
      // Use the exact output id; even fresh generations can share a display name.
      const outputThumb = thumbnail(generationOutput.id);
      await page.getByRole('button', { name: labels.images, exact: true }).click();
      if (phase === 'after') {
        await expect(grid).toHaveAttribute('aria-selected', 'true');
        await shot('reference-library-grid', main.getByRole('listitem').filter({ has: outputThumb }), [
          generationOutput.id,
        ]);
        await selectList();
        await page.reload();
        await page.getByRole('button', { name: labels.images, exact: true }).click();
        await expect(list).toHaveAttribute('aria-selected', 'true');
      }
      await selectList();
      await shot('reference-library', main.getByRole('row').filter({ has: outputThumb }), [generationOutput.id]);

      const generationPath = `/image-generations/${generationId}`;
      await page.goto('/image-generations');
      const generationLink = page.locator(`a[href="${generationPath}"]`);
      const generationRow = main.getByRole('row').filter({ has: generationLink });
      if (phase === 'after') {
        await expect(grid).toHaveAttribute('aria-selected', 'true');
        await shot('generations-grid', generationLink, [generationOutput.id]);
      }
      await selectList();
      await shot('generations', generationRow);
      if (phase === 'after') {
        await grid.click();
        await generationLink.click();
      } else {
        await page.goto(generationPath);
      }
      await shot(
        'generation-detail',
        main.getByRole('heading', { name: invocations.invocationDetail.summary, exact: true }),
        [generationOutput.id, reference.id],
      );
      if (forcePreviewFailure) {
        assert(forced > 0, 'No preview request was intercepted');
      }
      await context.close();
    }
  }
} finally {
  await browser.close();
}
