import { sql } from 'drizzle-orm';
import { costEntries } from '../../../src/store/schema/index.ts';
import type { Orm } from '../../../src/store/store.ts';

/**
 * Recent spending for the Costs page. The shared fixture's own ledger rows
 * (`test/fixtures/admin-seed-costs.ts`) sit on fixed dates months back, so its
 * 24h/7d/14d/30d chart would always be empty; these rows are placed relative to
 * the moment the server boots, so every range has a shape to draw.
 *
 * Agent, vision, tool and replay charges link the fixture's real invocations
 * (with their creation time, so the links resolve); image attempts name a
 * generation the fixture never had, so their link shows as deleted. A fixed
 * pseudo-random sequence keeps the amounts the same on every boot.
 */

interface InvocationTarget {
  readonly id: bigint;
  readonly created_at: string;
  readonly chat_id: bigint;
  readonly host_kind: string;
  readonly host_chat_id: bigint | null;
  readonly chat_type: string;
  readonly chat_title: string | null;
  readonly chat_username: string | null;
  readonly message_thread_id: bigint;
}

const HOUR_MS = 3_600_000;

/** Purpose, model and a typical charge per call; the sequence below scales it. */
const PROFILES = [
  { role: 'agent', provider: 'openai', model: 'gpt-4.1-mini', cost: 0.006, input: 2_400, output: 320 },
  { role: 'agent', provider: 'anthropic', model: 'claude-sonnet-5-5', cost: 0.021, input: 3_100, output: 410 },
  { role: 'vision_chat', provider: 'openai', model: 'gpt-4.1-mini', cost: 0.0018, input: 1_100, output: 90 },
  { role: 'tool', provider: 'openai', model: 'gpt-4.1-nano', cost: 0.0006, input: 900, output: 140 },
  { role: 'decision', provider: null, model: 'typesafe/jev-1.14', cost: 0.0004, input: 1_300, output: null },
] as const;

/**
 * A 31-bit linear congruential sequence in exact integer arithmetic:
 * `Math.imul` keeps the low 32 bits of the product, so nothing passes
 * `Number.MAX_SAFE_INTEGER` and rounds.
 */
function sequence(seed: number): () => number {
  let state = seed;
  return () => {
    state = (Math.imul(state, 1_103_515_245) + 12_345) & 0x7fff_ffff;
    return state / 0x8000_0000;
  };
}

export function seedRecentCosts(orm: Orm, now = new Date()): void {
  const targets = orm.all<InvocationTarget>(sql`
    SELECT i.id, i.created_at, ch.id AS chat_id, ch.host_kind, ch.host_chat_id, ch.type AS chat_type,
           ch.title AS chat_title, ch.username AS chat_username, c.message_thread_id
      FROM invocations i
      JOIN conversations c ON c.id = i.conversation_id
      JOIN chats ch ON ch.id = c.chat_id
     ORDER BY i.id`);
  const random = sequence(20_261_215);
  const rows: (typeof costEntries.$inferInsert)[] = [];
  const push = (at: number, profile: (typeof PROFILES)[number], index: number, scale: number): void => {
    const target = targets[index % Math.max(1, targets.length)];
    const occurredAt = new Date(at).toISOString();
    const linked = profile.role !== 'decision' && target !== undefined;
    rows.push({
      source: profile.role === 'decision' ? 'decision' : 'model_call',
      sourceRef: `e2e-${rows.length}`,
      sourceCreatedAt: new Date(at - 2_000).toISOString(),
      occurredAt,
      role: profile.role,
      provider: profile.provider,
      model: profile.model,
      inputTokens: BigInt(Math.round(profile.input * scale)),
      outputTokens: profile.output === null ? null : BigInt(Math.round(profile.output * scale)),
      cacheReadTokens: profile.role === 'agent' ? BigInt(Math.round(profile.input * scale * 0.6)) : null,
      cacheWriteTokens: profile.role === 'agent' ? 0n : null,
      cost: Number((profile.cost * scale).toFixed(6)),
      invocationId: linked ? target.id : null,
      invocationCreatedAt: linked ? target.created_at : null,
      chatId: target?.chat_id ?? null,
      hostKind: target?.host_kind ?? null,
      hostChatId: target?.host_chat_id ?? null,
      chatType: target?.chat_type ?? null,
      chatTitle: target?.chat_title ?? null,
      chatUsername: target?.chat_username ?? null,
      messageThreadId: target?.message_thread_id ?? null,
    });
  };
  // Thirty days of traffic with a weekly rhythm and a quiet stretch of UTC night hours.
  // Every slot draws the same four numbers, kept or not, so the amounts of later
  // slots do not depend on which hours the boot time makes quiet.
  for (let hoursAgo = 30 * 24 - 1; hoursAgo >= 0; hoursAgo -= 1) {
    const at = now.getTime() - hoursAgo * HOUR_MS - Math.floor(random() * 50) * 60_000;
    const roll = random();
    const profile = PROFILES[Math.floor(random() * PROFILES.length)] ?? PROFILES[0];
    const scale = 0.5 + random() * 2;
    const hour = new Date(at).getUTCHours();
    const day = Math.floor(hoursAgo / 24);
    const activity = (hour >= 17 && hour <= 22 ? 0.15 : 0.7) * (day % 7 === 5 || day % 7 === 6 ? 0.6 : 1.1);
    if (roll <= activity) {
      push(at, profile, hoursAgo, scale);
    }
  }
  // A replay the operator ran yesterday, and an image attempt from last week.
  const replayAt = now.getTime() - 26 * HOUR_MS;
  const replayTarget = targets[0];
  rows.push({
    source: 'replay',
    sourceRef: 'e2e-replay-1',
    sourceCreatedAt: new Date(replayAt - 5_000).toISOString(),
    occurredAt: new Date(replayAt).toISOString(),
    role: 'replay',
    provider: 'anthropic',
    model: 'claude-sonnet-5-5',
    inputTokens: 4_200n,
    outputTokens: 520n,
    cacheReadTokens: 0n,
    cacheWriteTokens: 0n,
    cost: 0.0204,
    invocationId: replayTarget?.id ?? null,
    invocationCreatedAt: replayTarget?.created_at ?? null,
    chatId: replayTarget?.chat_id ?? null,
    hostKind: replayTarget?.host_kind ?? null,
    hostChatId: replayTarget?.host_chat_id ?? null,
    chatType: replayTarget?.chat_type ?? null,
    chatTitle: replayTarget?.chat_title ?? null,
    chatUsername: replayTarget?.chat_username ?? null,
    messageThreadId: replayTarget?.message_thread_id ?? null,
  });
  // A free call whose provider reported tokens: the ledger keeps it and the Costs page marks it Free.
  const freeAt = now.getTime() - 2 * HOUR_MS;
  const freeTarget = targets[1 % Math.max(1, targets.length)];
  rows.push({
    source: 'model_call',
    sourceRef: 'e2e-free-call-1',
    sourceCreatedAt: new Date(freeAt - 2_000).toISOString(),
    occurredAt: new Date(freeAt).toISOString(),
    role: 'agent',
    provider: 'local',
    model: 'local/free-chat',
    inputTokens: 800n,
    outputTokens: 90n,
    cacheReadTokens: 1_200n,
    cacheWriteTokens: 200n,
    cost: 0,
    invocationId: freeTarget?.id ?? null,
    invocationCreatedAt: freeTarget?.created_at ?? null,
    chatId: freeTarget?.chat_id ?? null,
    hostKind: freeTarget?.host_kind ?? null,
    hostChatId: freeTarget?.host_chat_id ?? null,
    chatType: freeTarget?.chat_type ?? null,
    chatTitle: freeTarget?.chat_title ?? null,
    chatUsername: freeTarget?.chat_username ?? null,
    messageThreadId: freeTarget?.message_thread_id ?? null,
  });
  const imageAt = now.getTime() - 6 * 24 * HOUR_MS;
  rows.push({
    source: 'image_attempt',
    sourceRef: 'e2e-image-attempt-1',
    sourceCreatedAt: new Date(imageAt - 40_000).toISOString(),
    occurredAt: new Date(imageAt).toISOString(),
    role: 'image_generation',
    provider: 'openrouter',
    model: 'google/gemini-2.5-flash-image',
    cost: 0.039,
    imageGenerationId: 'e2e-deleted-generation',
  });
  // The ledger lists by id, which the runtime hands out in settle order: insert oldest first.
  rows.sort((left, right) => left.occurredAt.localeCompare(right.occurredAt));
  for (let start = 0; start < rows.length; start += 200) {
    orm
      .insert(costEntries)
      .values(rows.slice(start, start + 200))
      .run();
  }
}
