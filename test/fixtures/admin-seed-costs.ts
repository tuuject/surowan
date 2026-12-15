import { sql } from 'drizzle-orm';
import { recordModelCallCharge } from '../../src/store/cost-ledger.ts';
import type { Orm } from '../../src/store/store.ts';
import { T } from './admin-seed-data.ts';

/**
 * Spending ledger rows for the admin fixtures: the charges of the seeded model
 * calls, recorded the way the runtime records them, plus history the retention
 * sweep has already thinned out — an agent charge whose invocation is gone, a
 * Decisions gate charge and an image generation attempt whose generation was
 * deleted — so the Costs page shows both live and disabled links.
 */
export function seedAdminCosts(orm: Orm): void {
  orm.run(sql`INSERT INTO cost_entries (source, source_ref, source_created_at, occurred_at, role, provider, model,
      input_tokens, output_tokens, cache_read_tokens, cache_write_tokens, cost, invocation_id, invocation_created_at,
      image_generation_id, chat_id, host_kind, host_chat_id, chat_type, chat_title, chat_username, message_thread_id)
    VALUES
      ('model_call', '6990', '2026-07-01T09:00:00.000Z', '2026-07-01T09:00:03.000Z', 'agent', 'openai', 'gpt-4.1-mini',
       2400, 310, 1800, 0, 0.0071, 3990, '2026-07-01T08:59:58.000Z', NULL,
       ${T.chat}, 'telegram', 123456789, 'supergroup', 'Surowan Test Group', 'surowan_test', 0),
      ('decision', '77', '2026-07-01T08:59:57.000Z', '2026-07-01T08:59:58.000Z', 'decision', NULL, 'typesafe/jev-1.14',
       1300, NULL, NULL, NULL, 0.0004, NULL, NULL, NULL,
       ${T.chat}, 'telegram', 123456789, 'supergroup', 'Surowan Test Group', 'surowan_test', 0),
      ('image_attempt', '9b8f0d2e-4c1a-4f55-8d0b-1f2e3a4b5c6d', '2026-08-15T12:00:00.000Z', '2026-08-15T12:00:41.000Z',
       'image_generation', 'openrouter', 'google/gemini-2.5-flash-image', 1290, 1300, NULL, NULL, 0.039, NULL, NULL,
       '0c4b1d5e-6f70-4812-9a3b-4c5d6e7f8091', NULL, NULL, NULL, NULL, NULL, NULL, NULL)`);
  // Booked after the older history, as the runtime would have: the ledger pages by id.
  for (const id of [T.modelOkA, T.modelFailedB, T.modelOkB]) {
    recordModelCallCharge(orm, id);
  }
}
