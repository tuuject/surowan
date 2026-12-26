/**
 * `/image-generate` scenes for `ui-capture.mjs`. The shared fixture answers
 * `/api/image` with 503, so these scenes answer it in the page: a generation
 * whose outputs settle one by one, at a moment each scene picks.
 */
import { strict as assert } from 'node:assert';

const PROMPT = '雨夜的霓虹街景，一只白猫坐在便利店门口';
const GENERATION_ID = '5d0c1f6e-7f0e-4c6e-9d0a-2f1f3c1b7a10';
const SECOND_GENERATION_ID = '5d0c1f6e-7f0e-4c6e-9d0a-2f1f3c1b7a11';
const COLORS = ['#7d97ab', '#c58fa3', '#8fae8b', '#b59a6a', '#8d86b8', '#6fa7a0'];

const assetId = (index) => `00000000-0000-4000-8000-00000000000${index}`;

export function picture(index) {
  const color = COLORS[index % COLORS.length];
  return `<svg xmlns="http://www.w3.org/2000/svg" width="512" height="512" viewBox="0 0 512 512">
    <rect width="512" height="512" fill="#e9eef2"/><circle cx="${150 + index * 45}" cy="150" r="56" fill="#f2d8a8"/>
    <path d="M0 340 L140 220 L250 320 L360 210 L512 340 L512 512 L0 512 Z" fill="${color}"/></svg>`;
}

/** The status endpoint's one model; `maxOutputs` is what each scene varies. */
export function status(maxOutputs) {
  return {
    enabled: true,
    models: [
      {
        id: 'nano-banana',
        name: 'Nano Banana 2',
        capabilities: {
          imageInput: true,
          maxInputImages: 14,
          maxOutputs,
          aspectRatios: ['auto', '1:1', '16:9'],
          resolutionClasses: ['auto'],
          sizeControl: 'pixels',
          outputSizes: ['auto', '1K', '2K', '4K'],
        },
      },
    ],
  };
}

/** One record as the API reports it; `items` lists what each started output came to. */
function generation(outputCount, items, settled) {
  const attempts = items.map((state, itemIndex) => ({
    id: `attempt-${itemIndex}`,
    round: 1,
    itemIndex,
    status: state,
    startedAt: '2026-12-23T10:00:00.000Z',
    finishedAt: state === 'running' ? null : '2026-12-23T10:00:20.000Z',
    error: state === 'failed' ? { code: 'provider_http_error', message: '上游返回 HTTP 502' } : null,
    providerRequestId: null,
    usage: null,
    outputAssetId: state === 'succeeded' ? assetId(itemIndex) : null,
    requestJson: null,
    responseJson: null,
  }));
  const failed = attempts.find((attempt) => attempt.error !== null);
  return {
    id: GENERATION_ID,
    status: settled ?? (items.length === 0 ? 'queued' : 'running'),
    source: 'admin',
    actorName: 'admin',
    createdAt: '2026-12-23T10:00:00.000Z',
    finishedAt: settled === undefined ? null : '2026-12-23T10:01:00.000Z',
    snapshot: {
      authored: {
        authoredPrompt: PROMPT,
        modelId: 'nano-banana',
        aspectRatio: 'auto',
        resolution: 'auto',
        outputSize: 'auto',
        outputCount,
      },
      resolvedPrompt: PROMPT,
      finalPrompt: PROMPT,
      promptAssets: [],
      imageAssets: [],
    },
    attempts,
    outputs: attempts
      .filter((attempt) => attempt.status === 'succeeded')
      .map(({ itemIndex }) => ({
        id: assetId(itemIndex),
        name: `Nano Banana 2 输出 ${itemIndex + 1}`,
        mime: 'image/svg+xml',
        width: 512,
        height: 512,
      })),
    error: settled === undefined || failed === undefined ? null : failed.error,
  };
}

/** Answers the whole image API; `read` returns the record for the n-th progress read (from 0), `id` names the run. */
async function stubImageApi(page, { maxOutputs, read, id = GENERATION_ID }) {
  let reads = 0;
  await page.route('**/api/image/**', async (route) => {
    const request = route.request();
    const path = new URL(request.url()).pathname.replace(/^\/api\/image\//, '');
    if (path === 'status') {
      return await route.fulfill({ json: status(maxOutputs) });
    }
    if (path.startsWith('images/') && path.endsWith('/content')) {
      return await route.fulfill({ contentType: 'image/svg+xml', body: picture(Number(path.split('/')[1].at(-1))) });
    }
    if (path === 'generations' && request.method() === 'POST') {
      const { output_count: outputCount } = request.postDataJSON();
      return await route.fulfill({
        status: 201,
        json: { generation: { ...generation(outputCount, []), id }, replayed: false },
      });
    }
    if (path === `generations/${id}`) {
      const record = read(reads);
      reads += 1;
      return record === null
        ? await route.fulfill({ status: 503, json: { error: 'unavailable', message: 'The panel is restarting' } })
        : await route.fulfill({ json: { ...record, id } });
    }
    return await route.fulfill({ json: { items: [], total: 0, limit: 50, offset: 0 } });
  });
}

async function openForm(page) {
  await page.goto('/image-generate');
  await page.getByLabel('生成提示词', { exact: true }).fill(PROMPT);
}

async function submit(page) {
  await page.getByRole('button', { name: '生成', exact: true }).click();
  await page.getByRole('link', { name: '审计详情', exact: true }).waitFor();
}

/** The count control was a number input before it became a select; `before` captures still need the old one. */
async function chooseCount(page, count) {
  const field = page.getByLabel('数量', { exact: true });
  if ((await field.evaluate((node) => node.tagName)) === 'SELECT') {
    await field.selectOption(String(count));
  } else {
    await field.fill(String(count));
  }
}

/** Submits, then waits for the toast to leave; the first progress reads have landed by then. */
function outputScene(id, count, read) {
  return {
    id,
    async run(page) {
      await stubImageApi(page, { maxOutputs: 10, read });
      await openForm(page);
      await chooseCount(page, count);
      await submit(page);
      await page.getByText('生成已提交', { exact: true }).waitFor({ state: 'hidden' });
    },
  };
}

export const IMAGE_GENERATE_SCENES = [
  {
    id: 'image-generate-form',
    async run(page) {
      await stubImageApi(page, { maxOutputs: 10, read: () => null });
      await openForm(page);
      await chooseCount(page, 4);
    },
  },
  {
    id: 'image-generate-single-output-model',
    async run(page) {
      await stubImageApi(page, { maxOutputs: 1, read: () => null });
      await openForm(page);
    },
  },
  outputScene('image-generate-running', 4, () => generation(4, ['succeeded', 'running'])),
  outputScene('image-generate-partial', 4, () =>
    generation(4, ['succeeded', 'failed', 'succeeded', 'succeeded'], 'partial'),
  ),
  outputScene('image-generate-progress-unreadable', 2, () => null),
  {
    id: 'image-generate-audit-partial',
    async run(page) {
      const settled = generation(4, ['succeeded', 'failed', 'succeeded', 'succeeded'], 'partial');
      await stubImageApi(page, { maxOutputs: 10, read: () => settled });
      await page.goto(`/image-generations/${GENERATION_ID}`);
      await page.getByRole('img', { name: 'Nano Banana 2 输出 4' }).waitFor();
    },
  },
];

/** Saves the output limit of every image model through the config API, leaving everything else as it is. */
async function saveOutputLimit(page, maxOutputs) {
  const { enabled, models, revision } = await (await page.request.get('/api/image/config')).json();
  if (models.every((model) => model.capabilities.maxOutputs === maxOutputs)) {
    return;
  }
  const saved = await page.request.put('/api/image/config', {
    headers: { 'if-match': revision },
    data: {
      enabled,
      credentials: {},
      models: models.map((model) => ({ ...model, capabilities: { ...model.capabilities, maxOutputs } })),
    },
  });
  assert(saved.ok(), `image config save failed: ${saved.status()}`);
}

export const IMAGE_GENERATE_FLOWS = [
  {
    id: 'image-generate-one-by-one',
    async run(page) {
      const steps = [
        generation(4, ['running']),
        generation(4, ['succeeded', 'running']),
        generation(4, ['succeeded', 'succeeded', 'running']),
        generation(4, ['succeeded', 'succeeded', 'failed', 'running']),
        generation(4, ['succeeded', 'succeeded', 'failed', 'succeeded'], 'partial'),
      ];
      await stubImageApi(page, { maxOutputs: 10, read: (index) => steps[Math.min(index, steps.length - 1)] });
      await openForm(page);
      await page.waitForTimeout(700);
      await chooseCount(page, 4);
      await page.waitForTimeout(700);
      await submit(page);
      await page.getByRole('link', { name: '审计详情', exact: true }).scrollIntoViewIfNeeded();
      await page.getByRole('img', { name: 'Nano Banana 2 输出 4' }).waitFor({ timeout: 30_000 });
      await page.waitForTimeout(1_500);
    },
  },
  {
    // Needs a server with a real image worker and a faked vendor (`E2E_SEED_LOCALE=zh-CN node e2e/server.ts`).
    // It first saves an output limit of 1, the state older models are in, and leaves the limit at 10.
    id: 'image-generate-real-raise-limit',
    async run(page) {
      await saveOutputLimit(page, 1);
      await openForm(page);
      await page.waitForTimeout(700);
      // The settings open in a second tab, recorded as its own video; the prompt stays in this one.
      const opened = page.waitForEvent('popup');
      await page.getByRole('main').getByRole('link', { name: '图片设置', exact: true }).click();
      const settings = await opened;
      await settings.getByRole('button', { name: '同步能力', exact: true }).click();
      await settings.getByText('已同步 1 个模型，保存后生效', { exact: true }).waitFor();
      await settings.getByText('最多 10 张输出', { exact: true }).scrollIntoViewIfNeeded();
      await settings.waitForTimeout(700);
      await settings.getByRole('button', { name: '保存并应用', exact: true }).click();
      await settings.getByText('图片生成配置已应用', { exact: true }).waitFor();
      await settings.close();
      // Headless tabs are always visible, so returning to this one has to be announced.
      await page.evaluate(() => window.dispatchEvent(new Event('visibilitychange')));
      await page.getByLabel('数量', { exact: true }).locator('option[value="10"]').waitFor({ state: 'attached' });
      await chooseCount(page, 4);
      await submit(page);
      await page.getByRole('link', { name: '审计详情', exact: true }).scrollIntoViewIfNeeded();
      await page.getByText('生成结束，成功 4/4', { exact: true }).waitFor({ timeout: 20_000 });
      await page.waitForTimeout(1_000);
      await page.getByRole('link', { name: '审计详情', exact: true }).click();
      await page.getByText('4/4', { exact: true }).waitFor();
      await page.waitForTimeout(1_500);
    },
  },
  {
    id: 'image-generate-progress-recovers',
    async run(page) {
      const running = generation(3, ['succeeded', 'running']);
      const steps = [running, running, null, null, generation(3, ['succeeded', 'succeeded', 'running'])];
      const settled = generation(3, ['succeeded', 'succeeded', 'succeeded'], 'succeeded');
      await stubImageApi(page, { maxOutputs: 10, read: (index) => (index < steps.length ? steps[index] : settled) });
      await openForm(page);
      await chooseCount(page, 3);
      await submit(page);
      await page.getByRole('link', { name: '审计详情', exact: true }).scrollIntoViewIfNeeded();
      const unreadable = page.getByText('暂时读不到生成进度，正在自动重试。', { exact: true });
      await unreadable.waitFor();
      await unreadable.waitFor({ state: 'hidden' });
      await page.getByText('生成结束，成功 3/3', { exact: true }).waitFor();
      await page.waitForTimeout(1_500);
    },
  },
  {
    id: 'image-generate-all-failed',
    async run(page) {
      const steps = [generation(3, ['running']), generation(3, ['failed', 'running'])];
      const settled = generation(3, ['failed', 'failed', 'failed'], 'failed');
      await stubImageApi(page, { maxOutputs: 10, read: (index) => steps[index] ?? settled });
      await openForm(page);
      await chooseCount(page, 3);
      await submit(page);
      await page.getByRole('link', { name: '审计详情', exact: true }).scrollIntoViewIfNeeded();
      await page.getByText('生成结束，成功 0/3', { exact: true }).waitFor();
      await page.waitForTimeout(1_500);
    },
  },
  {
    // A run that partly failed, then its audit page: the finished images should be there too.
    id: 'image-generate-partial-audit',
    async run(page) {
      const settled = generation(4, ['succeeded', 'failed', 'succeeded', 'succeeded'], 'partial');
      await stubImageApi(page, {
        maxOutputs: 10,
        read: (index) => (index < 2 ? generation(4, ['succeeded', 'running']) : settled),
      });
      await openForm(page);
      await chooseCount(page, 4);
      await submit(page);
      await page.getByRole('link', { name: '审计详情', exact: true }).scrollIntoViewIfNeeded();
      await page.getByText('生成结束，成功 3/4', { exact: true }).waitFor();
      await page.waitForTimeout(1_500);
      await page.getByRole('link', { name: '审计详情', exact: true }).click();
      await page.getByText('3/4', { exact: true }).waitFor();
      await page.waitForTimeout(2_000);
    },
  },
  {
    // Submits again while the first run is going, then leaves the page and comes back.
    id: 'image-generate-second-run-and-return',
    async run(page) {
      await stubImageApi(page, { maxOutputs: 10, read: () => generation(4, ['succeeded', 'running']) });
      await openForm(page);
      await chooseCount(page, 4);
      await submit(page);
      await page.getByRole('img', { name: 'Nano Banana 2 输出 1' }).waitFor();
      await page.waitForTimeout(1_000);
      await chooseCount(page, 2);
      await page.unroute('**/api/image/**');
      await stubImageApi(page, { maxOutputs: 10, read: () => generation(2, []), id: SECOND_GENERATION_ID });
      await submit(page);
      await page.getByText('正在生成，已完成 0/2', { exact: true }).waitFor();
      await page.waitForTimeout(2_500);
      await page.getByRole('link', { name: '审计详情', exact: true }).click();
      await page.getByText('0/2', { exact: true }).waitFor();
      await page.waitForTimeout(1_500);
      await page.goBack();
      await page.getByText('提交后输出会显示在这里。', { exact: true }).waitFor();
      await page.waitForTimeout(1_500);
    },
  },
  {
    id: 'image-generate-ten',
    async run(page) {
      const settled = generation(10, Array(10).fill('succeeded'), 'succeeded');
      await stubImageApi(page, {
        maxOutputs: 10,
        read: (index) => (index >= 5 ? settled : generation(10, [...Array(index * 2).fill('succeeded'), 'running'])),
      });
      await openForm(page);
      await chooseCount(page, 10);
      await submit(page);
      await page.getByText('正在生成，已完成 4/10', { exact: true }).waitFor();
      await page.getByRole('link', { name: '审计详情', exact: true }).scrollIntoViewIfNeeded();
      await page.getByRole('img', { name: 'Nano Banana 2 输出 10' }).waitFor({ timeout: 20_000 });
      await page.waitForTimeout(1_500);
    },
  },
];
