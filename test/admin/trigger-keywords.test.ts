/**
 * Trigger keyword writes from the Admin API: per-Chat keywords on the
 * participation route and each host's global `/api/<host>/trigger-keywords`
 * route. Every case runs a real configuration file, reloader and AdminServer;
 * the hot-reload cases also read the running `ParticipationRegistry`, the Chat
 * list view and the proactive direct-trigger path.
 */

import type { Update } from 'grammy/types';
import { describe, expect, test, vi } from 'vitest';
import type { ChatWriteResponse } from '../../apps/admin-next/src/lib/api/chats.ts';
import { TelegramIngestion } from '../../src/ingress/telegram-ingestion/index.ts';
import { bucketDirectTriggerKind } from '../../src/orchestration/direct-trigger.ts';
import { BucketScheduler } from '../../src/orchestration/scheduler/index.ts';
import { compileParticipation } from '../../src/platform/participation.ts';
import { ParticipationRegistry } from '../../src/store/participation.ts';
import { fixture } from './chats-fixtures.ts';
import { DISCORD_SECTION, fileDiscord, put, started } from './discord-fixtures.ts';
import { readJson } from './fixtures.ts';

describe('global trigger keywords', () => {
  test('GET views report saved and active keywords and PUT /telegram/trigger-keywords applies hot', async () => {
    const p = await started({
      transform: (config) => {
        config.telegram.chats = [{ id: -100555, instructions_file: 'chat-instructions.md' }];
      },
    });
    const before = await readJson(await p.call('/telegram'));
    expect(before.trigger_keywords).toEqual({ saved: [], active: [] });

    const gatedBefore = compileParticipation({ global: undefined, chat: undefined, timezone: 'UTC' })?.gated ?? false;
    const response = await p.call(
      '/telegram/trigger-keywords',
      put(before.revision, { trigger_keywords: ['  Wake ', 'wake', 'UP'] }),
    );
    expect(response.status).toBe(200);
    const body = await readJson(response);
    expect(body.trigger_keywords).toEqual({ saved: ['Wake', 'UP'], active: ['Wake', 'UP'] });
    expect(body.apply.restart_required).toEqual([]);
    expect(body.apply.applied).toContain('telegram.participation');

    const file = JSON.parse(await p.configText()) as { telegram: Record<string, unknown> };
    expect(file.telegram.participation).toEqual({ trigger_keywords: ['Wake', 'UP'] });
    expect(p.fixture.configStore.current().config.telegram.participation?.trigger_keywords).toEqual(['Wake', 'UP']);

    // The running registry sees the new keywords at once, even without a per-Chat block.
    const registry = new ParticipationRegistry(p.fixture.configStore);
    expect(
      registry.ruleFor(p.fixture.store.orm, { hostKind: 'telegram', hostChatId: -100555n }, 'supergroup'),
    ).toMatchObject({ gated: false, keywords: ['wake', 'up'] });
    const gatedAfter =
      compileParticipation({
        global: p.fixture.configStore.current().config.telegram.participation,
        chat: undefined,
        timezone: 'UTC',
      })?.gated ?? false;
    expect(gatedAfter).toBe(gatedBefore);
    // The Chats view reports the same saved value with nothing waiting for a restart.
    const chats = await readJson(await p.call('/chats'));
    expect(chats.restart_required).toEqual([]);
    expect(chats.global_participation).toEqual({ trigger_keywords: ['Wake', 'UP'] });

    // Saving the same value writes nothing.
    const text = await p.configText();
    const noop = await p.call('/telegram/trigger-keywords', put(body.revision, { trigger_keywords: ['Wake', 'UP'] }));
    expect(noop.status).toBe(200);
    expect((await readJson(noop)).apply).toEqual({ applied: [], restart_required: [], outside_serve: [] });
    expect(await p.configText()).toBe(text);

    // Clearing the last keyword removes the whole participation key rather than leaving {}.
    const cleared = await p.call('/telegram/trigger-keywords', put(body.revision, { trigger_keywords: [] }));
    expect(cleared.status).toBe(200);
    const clearedBody = await readJson(cleared);
    expect(clearedBody.trigger_keywords).toEqual({ saved: [], active: [] });
    expect(JSON.parse(await p.configText()).telegram).not.toHaveProperty('participation');
    expect(p.fixture.configStore.current().config.telegram.participation).toBeUndefined();
    expect(
      registry.ruleFor(p.fixture.store.orm, { hostKind: 'telegram', hostChatId: -100555n }, 'supergroup'),
    ).toBeUndefined();
  });

  test('a keyword write preserves other participation fields and only clears the keyword field', async () => {
    const p = await started({
      transform: (config) => {
        config.telegram.participation = {
          active_windows: [{ start: '09:00', end: '10:00' }],
          trigger_keywords: ['Old'],
        };
      },
    });
    const before = await readJson(await p.call('/telegram'));
    expect(before.trigger_keywords).toEqual({ saved: ['Old'], active: ['Old'] });
    const updated = await p.call('/telegram/trigger-keywords', put(before.revision, { trigger_keywords: ['New'] }));
    expect(updated.status).toBe(200);
    const updatedBody = await readJson(updated);
    expect(updatedBody).toMatchObject({
      trigger_keywords: { saved: ['New'], active: ['New'] },
      apply: { applied: ['telegram.participation.trigger_keywords'], restart_required: [] },
    });
    expect(JSON.parse(await p.configText()).telegram.participation).toEqual({
      active_windows: [{ start: '09:00', end: '10:00' }],
      trigger_keywords: ['New'],
    });

    const cleared = await p.call('/telegram/trigger-keywords', put(updatedBody.revision, { trigger_keywords: null }));
    expect(cleared.status).toBe(200);
    expect(await readJson(cleared)).toMatchObject({
      trigger_keywords: { saved: [], active: [] },
      apply: { applied: ['telegram.participation.trigger_keywords'], restart_required: [] },
    });
    const participation = (JSON.parse(await p.configText()) as { telegram: { participation: Record<string, unknown> } })
      .telegram.participation;
    expect(participation).toEqual({ active_windows: [{ start: '09:00', end: '10:00' }] });
    expect(participation).not.toHaveProperty('trigger_keywords');
  });

  test('the Discord route writes Discord alone and accepts a programmatic credential', async () => {
    const p = await started({
      discord: { ...structuredClone(DISCORD_SECTION), chats: [{ id: '1122334455667788990' }] },
      transform: (config) => {
        config.telegram.participation = { trigger_keywords: ['telegram-only'] };
      },
    });
    const before = await readJson(await p.callWithKey('/discord'));
    expect(before.trigger_keywords).toEqual({ saved: [], active: [] });
    const response = await p.callWithKey(
      '/discord/trigger-keywords',
      put(before.revision, { trigger_keywords: ['  Dc ', 'dc'] }),
    );
    expect(response.status).toBe(200);
    expect(await readJson(response)).toMatchObject({
      trigger_keywords: { saved: ['Dc'], active: ['Dc'] },
      apply: { applied: ['discord.participation'], restart_required: [] },
    });
    expect(await fileDiscord(p)).toMatchObject({ participation: { trigger_keywords: ['Dc'] } });
    expect(
      (JSON.parse(await p.configText()) as { telegram: { participation: unknown } }).telegram.participation,
    ).toEqual({ trigger_keywords: ['telegram-only'] });
    const registry = new ParticipationRegistry(p.fixture.configStore);
    expect(
      registry.ruleFor(p.fixture.store.orm, { hostKind: 'discord', hostChatId: 1122334455667788990n }, 'group'),
    ).toMatchObject({ gated: false, keywords: ['dc'] });
  });

  test('PUT /<host>/trigger-keywords rejects malformed bodies and missing or stale revisions without writing', async () => {
    const p = await started();
    for (const host of ['telegram', 'discord']) {
      const path = `/${host}/trigger-keywords`;
      const { revision } = await readJson(await p.call(`/${host}`));
      const text = await p.configText();
      const rejected = async (init: RequestInit, status: number, error: string) => {
        const response = await p.call(path, init);
        expect({ host, status: response.status, error: (await readJson(response)).error }).toEqual({
          host,
          status,
          error,
        });
      };
      await rejected(put(revision, {}), 400, 'invalid_body');
      await rejected(put(revision, { trigger_keywords: 'x' }), 400, 'invalid_body');
      await rejected(put(revision, { trigger_keywords: [1] }), 400, 'invalid_body');
      await rejected(put(revision, { trigger_keywords: [''] }), 400, 'invalid_body');
      await rejected(put(revision, { trigger_keywords: ['   '] }), 400, 'invalid_body');
      await rejected(put(revision, { trigger_keywords: ['ok'], extra: true }), 400, 'invalid_body');
      await rejected(put(null, { trigger_keywords: ['ok'] }), 400, 'revision_required');
      await rejected(put('0'.repeat(64), { trigger_keywords: ['ok'] }), 409, 'config_conflict');
      expect((await p.call(path, { method: 'GET' })).status).toBe(405);
      expect(await p.configText()).toBe(text);
    }
  });

  test('PUT /telegram/trigger-keywords creates a missing telegram section from defaults', async () => {
    const p = await started({
      transform: (config) => {
        (config as unknown as Record<string, unknown>).telegram = undefined;
      },
    });
    const before = await readJson(await p.call('/telegram'));
    expect(before).toMatchObject({ telegram_section_present: false, trigger_keywords: { saved: [], active: [] } });
    const response = await p.call(
      '/telegram/trigger-keywords',
      put(before.revision, { trigger_keywords: ['created'] }),
    );
    expect(response.status).toBe(200);
    expect(await readJson(response)).toMatchObject({
      telegram_section_present: true,
      trigger_keywords: { saved: ['created'], active: ['created'] },
    });
    const file = JSON.parse(await p.configText()) as {
      telegram: {
        process_bot_messages: boolean;
        bucket_window_seconds: number;
        chats: unknown[];
        participation: unknown;
      };
    };
    expect(file.telegram.process_bot_messages).toBe(false);
    expect(file.telegram.bucket_window_seconds).toBe(15);
    expect(file.telegram.chats).toEqual([]);
    expect(file.telegram.participation).toEqual({ trigger_keywords: ['created'] });
  });
});

test('adding the first keyword to an empty global participation materializes active_windows: []', async () => {
  const p = await started({
    transform: (config) => {
      config.telegram.participation = {};
    },
  });
  const before = compileParticipation({
    global: p.fixture.configStore.current().config.telegram.participation,
    chat: undefined,
    timezone: 'UTC',
  });
  expect(before?.gated).toBe(true);
  const view = await readJson(await p.call('/telegram'));
  const response = await p.call(
    '/telegram/trigger-keywords',
    put(view.revision, { trigger_keywords: ['  Wake ', 'wake'] }),
  );
  expect(response.status).toBe(200);
  const body = await readJson(response);
  expect(body.trigger_keywords).toEqual({ saved: ['Wake'], active: ['Wake'] });
  expect(JSON.parse(await p.configText()).telegram.participation).toEqual({
    active_windows: [],
    trigger_keywords: ['Wake'],
  });
  const after = compileParticipation({
    global: p.fixture.configStore.current().config.telegram.participation,
    chat: undefined,
    timezone: 'UTC',
  });
  expect(after?.gated).toBe(before?.gated);
  expect(after?.keywords).toEqual(['wake']);
});

test('global keyword clears distinguish absent, empty and non-empty current values for null and []', async () => {
  for (const request of [null, []] as const) {
    const absent = await started({
      transform: (config) => {
        config.telegram.participation = {};
      },
    });
    const absentBytes = await absent.configText();
    const absentView = await readJson(await absent.call('/telegram'));
    const absentResponse = await absent.call(
      '/telegram/trigger-keywords',
      put(absentView.revision, { trigger_keywords: request }),
    );
    expect(absentResponse.status).toBe(200);
    expect((await readJson(absentResponse)).apply).toEqual({
      applied: [],
      restart_required: [],
      outside_serve: [],
    });
    expect(await absent.configText()).toBe(absentBytes);
    expect(JSON.parse(await absent.configText()).telegram.participation).toEqual({});

    const empty = await started({
      transform: (config) => {
        config.telegram.participation = { trigger_keywords: [] };
      },
    });
    const emptyView = await readJson(await empty.call('/telegram'));
    const emptyResponse = await empty.call(
      '/telegram/trigger-keywords',
      put(emptyView.revision, { trigger_keywords: request }),
    );
    expect(emptyResponse.status).toBe(200);
    expect(JSON.parse(await empty.configText()).telegram).not.toHaveProperty('participation');

    const nonEmpty = await started({
      transform: (config) => {
        config.telegram.participation = {
          active_windows: [{ start: '09:00', end: '10:00' }],
          trigger_keywords: ['Old'],
        };
      },
    });
    const nonEmptyView = await readJson(await nonEmpty.call('/telegram'));
    const nonEmptyResponse = await nonEmpty.call(
      '/telegram/trigger-keywords',
      put(nonEmptyView.revision, { trigger_keywords: request }),
    );
    expect(nonEmptyResponse.status).toBe(200);
    expect(JSON.parse(await nonEmpty.configText()).telegram.participation).toEqual({
      active_windows: [{ start: '09:00', end: '10:00' }],
    });
  }
});

test('a no-op keyword write keeps the reloader pending restart list', async () => {
  const p = await started({
    transform: (config) => {
      config.telegram.chats = [{ id: -100555, instructions_file: 'chat-instructions.md' }];
      config.telegram.participation = { trigger_keywords: ['Wake'] };
    },
  });
  const restart = await p.fixture.reloader.writeAndApply([
    { path: ['telegram', 'chats', 0, 'topic_ids'], value: [12] },
  ]);
  expect(restart.ok ? restart.restartRequired : []).toEqual(['telegram.chats[-100555].topic_ids']);
  const view = await readJson(await p.call('/telegram'));
  const text = await p.configText();
  const noop = await p.call('/telegram/trigger-keywords', put(view.revision, { trigger_keywords: ['Wake'] }));
  expect(noop.status).toBe(200);
  expect((await readJson(noop)).apply).toEqual({
    applied: [],
    restart_required: ['telegram.chats[-100555].topic_ids'],
    outside_serve: [],
  });
  expect(await p.configText()).toBe(text);
});

test('a keyword write matching saved but not active reports both sides without reloading the file', async () => {
  const p = await started({
    transform: (config) => {
      config.telegram.participation = { trigger_keywords: ['Wake'] };
    },
  });
  const parsed = JSON.parse(await p.configText()) as {
    telegram: { participation: { trigger_keywords: string[] } };
  };
  parsed.telegram.participation.trigger_keywords = ['Hand'];
  const handEdited = `${JSON.stringify(parsed, null, 2)}\n`;
  await p.fixture.writeText(handEdited);
  const before = await readJson(await p.call('/telegram'));
  expect(before.trigger_keywords).toEqual({ saved: ['Hand'], active: ['Wake'] });
  const response = await p.call('/telegram/trigger-keywords', put(before.revision, { trigger_keywords: ['Hand'] }));
  expect(response.status).toBe(200);
  const body = await readJson(response);
  expect(body.trigger_keywords).toEqual({ saved: ['Hand'], active: ['Wake'] });
  expect(body.apply).toEqual({ applied: [], restart_required: [], outside_serve: [] });
  expect(p.fixture.configStore.current().config.telegram.participation?.trigger_keywords).toEqual(['Wake']);
  expect(await p.configText()).toBe(handEdited);
});

test('the global keyword write accepts a list larger than the default 8 KiB body limit', async () => {
  const p = await started();
  const { revision } = await readJson(await p.call('/telegram'));
  const keywords = Array.from({ length: 1_200 }, (_, index) => `kw-${String(index).padStart(4, '0')}`);
  const bodyText = JSON.stringify({ trigger_keywords: keywords });
  expect(Buffer.byteLength(bodyText)).toBeGreaterThan(8_192);
  expect(Buffer.byteLength(bodyText)).toBeLessThan(64 * 1_024);
  const response = await p.call('/telegram/trigger-keywords', put(revision, { trigger_keywords: keywords }));
  expect(response.status).toBe(200);
  const body = await readJson(response);
  expect(body.trigger_keywords.saved).toEqual(keywords);
  expect(body.trigger_keywords.active).toEqual(keywords);
  expect(JSON.parse(await p.configText()).telegram.participation.trigger_keywords).toEqual(keywords);
});

describe('per-Chat trigger keywords and hot reload', () => {
  test('a panel per-Chat keyword write applies hot to saved/active, ruleFor and the proactive direct-trigger path', async () => {
    const f = await fixture((config) => {
      const chat = config.telegram.chats.find((entry) => entry.id === -100100);
      if (chat !== undefined) {
        delete chat.topic_ids;
      }
      config.telegram.proactive_reply = { enabled: true, base_probability: 0.2, increment: 0.1, hard_pity: 8 };
    });
    const registry = new ParticipationRegistry(f.configStore);
    const chatRef = { hostKind: 'telegram' as const, hostChatId: -100100n };
    expect(registry.ruleFor(f.store.orm, chatRef, 'supergroup')).toBeUndefined();

    const { revision } = await f.view();
    const response = await f.write(
      '/chats/-100100/participation',
      'PUT',
      { trigger_keywords: ['  Wake ', 'wake', 'UP'] },
      revision,
    );
    expect(response.status).toBe(200);
    const result = (await response.json()) as ChatWriteResponse;
    expect(result.apply.restart_required).toEqual([]);
    const saved = result.items.find((item) => item.id === '-100100');
    expect(saved?.saved?.participation).toEqual({ trigger_keywords: ['Wake', 'UP'] });
    expect(saved?.active?.participation).toEqual({ trigger_keywords: ['Wake', 'UP'] });
    expect(f.configStore.current().config.telegram.chats.find((chat) => chat.id === -100100)?.participation).toEqual({
      trigger_keywords: ['Wake', 'UP'],
    });

    // The registry recompiles on the published generation and returns the keywords-only rule at once.
    const rule = registry.ruleFor(f.store.orm, chatRef, 'supergroup');
    expect(rule).toMatchObject({ gated: false, keywords: ['wake', 'up'] });

    const random = vi.fn(() => 0.99);
    const bot = { id: 999n, username: 'SurowanBot' };
    const ingestion = new TelegramIngestion(f.store, f.configStore, { id: 999, username: 'SurowanBot' });
    const now = new Date('2026-08-15T13:00:00.000Z');
    const update = {
      update_id: 1,
      message: {
        message_id: 10,
        date: Math.floor(now.getTime() / 1000),
        chat: { id: -100100, type: 'supergroup', title: 'Group' },
        from: { id: 43, is_bot: false, first_name: 'Bob' },
        text: 'please wake up',
      },
    } as unknown as Update;
    const ingested = ingestion.ingest(update, now);
    expect(ingested.bucketId).toBeDefined();
    const scheduler = new BucketScheduler(
      f.store,
      f.configStore,
      async () => ({ state: 'completed', reason: 'done' }),
      undefined,
      undefined,
      { bot, random },
    );
    expect(scheduler.processDue(new Date(now.getTime() + 15_000))).toHaveLength(1);
    expect(random).not.toHaveBeenCalled();
    // The same rule keywords make the shared direct-trigger check (also used by the entry gate) see the hit.
    expect(
      bucketDirectTriggerKind({
        orm: f.store.orm,
        config: f.configStore.current().config,
        hostKind: 'telegram',
        bucketId: ingested.bucketId ?? 0n,
        bot,
        keywords: rule?.keywords ?? [],
      }),
    ).toBe('keyword');
  });
});
