import assert from 'node:assert/strict';
import { test } from 'vitest';
import { listSchema } from '../src/contracts.ts';
import { createTestCore, pngBytes } from './helpers.ts';

test('list search splits on whitespace, prefers every term, then falls back to any term', async () => {
  const run = await createTestCore({ providerFetch: async () => new Response('{}', { status: 500 }) });
  try {
    const seed = [
      {
        name: '蓝色大肥鱼',
        description: '三视图',
        category: '角色',
        keywords: 'whale girl, whale tail',
        visible: true,
      },
      {
        name: '雪乃碗',
        description: '三视图',
        category: '角色',
        keywords: 'bowl, 雪乃',
        visible: true,
      },
      {
        name: '鲸鱼背景',
        description: '深海',
        category: '场景',
        keywords: 'ocean',
        visible: true,
      },
      {
        name: '私下草图',
        description: '',
        category: '',
        keywords: 'deepseek hidden',
        visible: false,
      },
    ];
    for (const entry of seed) {
      const created = await run.core.images.create({
        name: entry.name,
        base64: (await pngBytes()).toString('base64'),
        mime: 'image/png',
        description: entry.description,
        category: entry.category,
        source: 'upload',
      });
      run.core.images.update(created.id, { keywords: entry.keywords, agentVisible: entry.visible });
    }

    const names = (q: string) => run.core.images.list(listSchema.parse({ q })).items.map((item) => item.name);
    const agentNames = (q: string) =>
      run.core.images.listAgentVisible(listSchema.parse({ q })).items.map((item) => item.name);

    // The whole query used to have to appear as one consecutive substring.
    assert.deepEqual(names('蓝色大肥鱼'), ['蓝色大肥鱼']);
    assert.deepEqual(names('whale'), ['蓝色大肥鱼']);
    assert.deepEqual(agentNames('whale'), ['蓝色大肥鱼']);
    assert.deepEqual(names('碗'), ['雪乃碗']);

    // Each term may hit a different field; every term must match when that is possible.
    assert.deepEqual(names('雪乃 碗'), ['雪乃碗']);
    assert.deepEqual(names('蓝色大肥鱼 whale'), ['蓝色大肥鱼']);
    assert.deepEqual(agentNames('雪乃 碗'), ['雪乃碗']);

    // AND misses because `deepseek` is absent, so the search falls back to any term.
    assert.deepEqual(new Set(names('蓝色大肥鱼 deepseek')), new Set(['私下草图', '蓝色大肥鱼']));
    assert.deepEqual(agentNames('蓝色大肥鱼 deepseek'), ['蓝色大肥鱼']);

    // Mixed Chinese and English terms, still falling back when AND finds nothing.
    assert.deepEqual(new Set(names('鲸鱼 fish whale')), new Set(['蓝色大肥鱼', '鲸鱼背景']));
    assert.deepEqual(new Set(agentNames('鲸鱼 fish whale')), new Set(['蓝色大肥鱼', '鲸鱼背景']));

    // Fallback ranks by how many terms matched: 鲸鱼背景 hits 鲸鱼 and ocean.
    const ranked = names('鲸鱼 whale ocean');
    assert.deepEqual(ranked[0], '鲸鱼背景');
    assert.equal(ranked.includes('蓝色大肥鱼'), true);

    // A blank query is not a search.
    assert.equal(run.core.images.list(listSchema.parse({ q: '   ' })).total, 4);
    assert.equal(run.core.images.listAgentVisible(listSchema.parse({ q: '\t' })).total, 3);

    // Duplicate terms do not change the match.
    assert.deepEqual(names('whale whale'), ['蓝色大肥鱼']);

    // Private assets stay out of the agent library even when a fallback term hits them.
    assert.deepEqual(names('deepseek'), ['私下草图']);
    assert.equal(agentNames('deepseek').includes('私下草图'), false);
  } finally {
    await run.cleanup();
  }
});

test('fallback search paginates the ranked any-term matches', async () => {
  const run = await createTestCore({ providerFetch: async () => new Response('{}', { status: 500 }) });
  try {
    // Create the two-hit asset first so recency alone would put alpha on page 1.
    const beta = await run.core.images.create({
      name: 'beta whale fish',
      base64: (await pngBytes()).toString('base64'),
      mime: 'image/png',
      description: '',
      category: '',
      source: 'upload',
    });
    await run.core.images.create({
      name: 'alpha whale',
      base64: (await pngBytes()).toString('base64'),
      mime: 'image/png',
      description: '',
      category: '',
      source: 'upload',
    });

    // AND of whale+fish+missing finds nothing; beta hits two terms and ranks first.
    const page = run.core.images.list(listSchema.parse({ q: 'whale fish missing', limit: 1, offset: 0 }));
    assert.equal(page.total, 2);
    assert.equal(page.items[0]?.id, beta.id);
    const next = run.core.images.list(listSchema.parse({ q: 'whale fish missing', limit: 1, offset: 1 }));
    assert.equal(next.items[0]?.name, 'alpha whale');
  } finally {
    await run.cleanup();
  }
});
