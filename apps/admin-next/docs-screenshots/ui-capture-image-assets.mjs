/**
 * Image-library scenes for `ui-capture.mjs`: the reference strip and the "More"
 * dialog of `/image-generate`, and the images tab of `/image-assets`. The shared
 * fixture answers `/api/image` with 503, so the library is served in the page,
 * filtered and paged the way the API does it. Every picture names its source.
 */
import { picture, status } from './ui-capture-image-generate.mjs';

const CAPTIONS = { generation: 'AI', chat: '群友', upload: '面板', tool: '工具' };

/** Newest first. Generated pictures fill the newest places, as they do in a library in daily use. */
const LIBRARY = [
  ['generation', 'Nano Banana 2 输出 1'],
  ['generation', 'Nano Banana 2 输出 2'],
  ['generation', 'Nano Banana 2 输出 3'],
  ['chat', '输入图 media-5123'],
  ['generation', 'Nano Banana 2 输出 1'],
  ['generation', 'Nano Banana 2 输出 2'],
  ['upload', '自设三视图.png'],
  ['generation', 'Nano Banana 2 输出 1'],
  ['tool', '输入图 tool-88'],
  ['chat', '输入图 media-5098'],
  ['generation', 'Nano Banana 2 输出 1'],
  ['upload', '便利店参考.jpg'],
  ['generation', 'Nano Banana 2 输出 1'],
  ['chat', '输入图 media-4980'],
  ['upload', '水彩花园.webp'],
  ['generation', 'Nano Banana 2 输出 4'],
].map(([source, name], index) => ({
  id: `00000000-0000-4000-8000-0000000001${String(index).padStart(2, '0')}`,
  name,
  mime: 'image/png',
  width: 512,
  height: 512,
  bytes: 48_000,
  description: '',
  category: '',
  keywords: source === 'upload' ? '自设, 参考' : '',
  agentVisible: source === 'upload',
  source,
  generationId: null,
  outputIndex: null,
  createdAt: new Date(Date.UTC(2026, 11, 23, 10, 0) - index * 3_600_000).toISOString(),
}));

function labelledPicture(index) {
  const caption = CAPTIONS[LIBRARY[index].source];
  return picture(index % 6).replace(
    '</svg>',
    `<text x="256" y="452" text-anchor="middle" font-family="sans-serif" font-size="88" font-weight="700" fill="#fff">${caption}</text></svg>`,
  );
}

async function stubLibrary(page) {
  await page.route('**/api/image/**', async (route) => {
    const url = new URL(route.request().url());
    const path = url.pathname.replace(/^\/api\/image\//, '');
    if (path === 'status') {
      return await route.fulfill({ json: status(10) });
    }
    if (path.startsWith('images/') && path.endsWith('/content')) {
      const index = Number(path.split('/')[1].slice(-2));
      return await route.fulfill({ contentType: 'image/svg+xml', body: labelledPicture(index) });
    }
    const asset = LIBRARY.find(({ id }) => path === `images/${id}`);
    if (asset !== undefined) {
      return await route.fulfill({ json: asset });
    }
    const limit = Number(url.searchParams.get('limit') ?? 30);
    const offset = Number(url.searchParams.get('offset') ?? 0);
    if (path !== 'images') {
      return await route.fulfill({ json: { items: [], total: 0, limit, offset } });
    }
    const query = url.searchParams.get('q') ?? '';
    const sources = (url.searchParams.get('source') ?? '').split(',').filter((source) => source !== '');
    const matched = LIBRARY.filter(
      ({ name, source }) => name.includes(query) && (sources.length === 0 || sources.includes(source)),
    );
    return await route.fulfill({
      json: { items: matched.slice(offset, offset + limit), total: matched.length, limit, offset },
    });
  });
}

async function picturesLoaded(page) {
  await page.waitForFunction(() => {
    const pictures = [...document.querySelectorAll('img[src*="/api/image/images/"]')];
    return pictures.length > 0 && pictures.every((image) => image.complete);
  });
}

async function openPicker(page) {
  await stubLibrary(page);
  await page.goto('/image-generate');
  await picturesLoaded(page);
}

async function openLibrary(page) {
  await openPicker(page);
  await page.getByRole('button', { name: '更多', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: '参考图素材库' });
  await dialog.getByText('共 16 条').waitFor();
  await picturesLoaded(page);
  return dialog;
}

async function openAssets(page, view) {
  await stubLibrary(page);
  await page.addInitScript((value) => localStorage.setItem('admin-image-assets-view', value), view);
  await page.goto('/image-assets');
  // The tabs were plain buttons before the filter moved into a card.
  const name = { name: '图片', exact: true };
  await page.getByRole('tab', name).or(page.getByRole('button', name)).click();
  await picturesLoaded(page);
}

/** Fills the filter card, expanding it first on a phone, and runs the search. `undefined` leaves a field alone. */
async function applyFilter(scope, { source, search }, pause = async () => {}) {
  const card = scope.locator('[data-list-filter]');
  const collapsed = card.getByRole('button', { name: /筛选条件/, expanded: false });
  if (await collapsed.isVisible()) {
    await collapsed.click();
    await pause();
  }
  if (source !== undefined) {
    await card.getByLabel('来源', { exact: true }).selectOption({ label: source });
  }
  if (search !== undefined) {
    await card.getByRole('textbox').fill(search);
  }
  await pause();
  await card.getByRole('button', { name: '搜索', exact: true }).click();
}

export const IMAGE_ASSETS_SCENES = [
  { id: 'image-assets-recent-strip', run: openPicker },
  { id: 'image-assets-library-dialog', run: openLibrary },
  {
    id: 'image-assets-library-dialog-filtered',
    afterOnly: true,
    async run(page) {
      const dialog = await openLibrary(page);
      await applyFilter(dialog, { source: '群友上传' });
      await dialog.getByText('共 3 条').waitFor();
      await picturesLoaded(page);
    },
  },
  { id: 'image-assets-page-grid', run: (page) => openAssets(page, 'grid') },
  { id: 'image-assets-page-list', afterOnly: true, run: (page) => openAssets(page, 'list') },
  {
    id: 'image-assets-page-filtered',
    afterOnly: true,
    async run(page) {
      await openAssets(page, 'grid');
      await applyFilter(page, { source: '面板上传' });
      await page.getByText('共 3 条').waitFor();
      await picturesLoaded(page);
    },
  },
];

export const IMAGE_ASSETS_FLOWS = [
  {
    // The strip holds hand-uploaded pictures only; the dialog narrows by source, searches inside it and picks one.
    id: 'image-assets-filter-library',
    async run(page) {
      const dialog = await openLibrary(page);
      const pause = () => page.waitForTimeout(900);
      await pause();
      await applyFilter(dialog, { source: 'AI 生成' }, pause);
      await dialog.getByText('共 9 条').waitFor();
      await pause();
      await applyFilter(dialog, { source: '群友上传' }, pause);
      await dialog.getByText('共 3 条').waitFor();
      await pause();
      await applyFilter(dialog, { search: '便利店' }, pause);
      await dialog.getByText('没有符合条件的图片').waitFor();
      await pause();
      await applyFilter(dialog, { search: '5098' }, pause);
      await dialog.getByText('共 1 条').waitFor();
      await pause();
      await dialog.getByRole('button', { name: /media-5098/ }).click();
      await dialog.waitFor({ state: 'hidden' });
      await page.waitForTimeout(1_200);
    },
  },
  {
    id: 'image-assets-filter-page',
    async run(page) {
      await openAssets(page, 'grid');
      const pause = () => page.waitForTimeout(900);
      await pause();
      for (const [source, count] of [
        ['AI 生成', 9],
        ['群友上传', 3],
        ['面板上传', 3],
      ]) {
        await applyFilter(page, { source }, pause);
        await page.getByText(`共 ${count} 条`).waitFor();
        await pause();
      }
      await page.locator('[data-list-filter]').getByRole('button', { name: '重置', exact: true }).click();
      await page.getByText('共 16 条').waitFor();
      await pause();
    },
  },
];
