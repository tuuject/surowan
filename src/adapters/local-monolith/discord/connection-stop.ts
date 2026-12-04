/**
 * Database side of stopping a Discord instance.
 *
 * Work already accepted for Discord conversations must not survive a stop: a
 * replaced bot must not send the reply its predecessor queued. The shared pass
 * in `store/host-stop.ts` does it, scoped to the Discord host and stamped with
 * Discord's own reason code; Telegram and Playground queues are never touched.
 */

import {
  type AbandonedHostWork,
  abandonHostWork,
  type RunningInvocation,
  restoreAbandonedReceipts as restoreReceipts,
  waitForInvocations,
} from '../../../store/host-stop.ts';
import type { BusinessStore } from '../../../store/store.ts';
import { DISCORD_HOST_KIND } from './identity.ts';

/** The one reason code an instance stop writes. */
export const DISCORD_STOPPED_REASON = 'discord_stopped';

export type AbandonedDiscordWork = AbandonedHostWork;

/** Closes everything Discord has not started; see `abandonHostWork`. */
export function abandonDiscordWork(store: BusinessStore, now = new Date()): AbandonedDiscordWork {
  return abandonHostWork(store, DISCORD_HOST_KIND, DISCORD_STOPPED_REASON, now);
}

/** Waits until the aborted runs have persisted their own terminal state. */
export function waitForDiscordInvocations(
  store: BusinessStore,
  runs: readonly RunningInvocation[],
  timeoutMs: number,
  signal: AbortSignal | undefined,
): Promise<readonly bigint[]> {
  return waitForInvocations(store, DISCORD_HOST_KIND, runs, timeoutMs, signal);
}

/** Returns the receipts of interrupted runs whose delivery provably never started to `pending`. */
export function restoreAbandonedReceipts(
  store: BusinessStore,
  runs: readonly RunningInvocation[],
  now = new Date(),
): void {
  restoreReceipts(store, DISCORD_HOST_KIND, runs, DISCORD_STOPPED_REASON, now);
}
