/**
 * Database side of stopping a Telegram instance.
 *
 * Work already accepted for Telegram conversations must not survive a stop; the
 * shared pass in `store/host-stop.ts` does it, scoped to the Telegram host and
 * stamped with Telegram's own reason code. Rooms keep their queue exactly as it
 * is.
 */

import {
  type AbandonedHostWork,
  abandonHostWork,
  type RunningInvocation,
  restoreAbandonedReceipts as restoreReceipts,
  waitForInvocations,
} from '../../../store/host-stop.ts';
import type { BusinessStore } from '../../../store/store.ts';

/** The one reason code an instance stop writes. */
export const TELEGRAM_STOPPED_REASON = 'telegram_stopped';

export type AbandonedTelegramWork = AbandonedHostWork;

/** Closes everything Telegram has not started; see `abandonHostWork`. */
export function abandonTelegramWork(store: BusinessStore, now = new Date()): AbandonedTelegramWork {
  return abandonHostWork(store, 'telegram', TELEGRAM_STOPPED_REASON, now);
}

/** Waits until the aborted runs have persisted their own terminal state. */
export function waitForTelegramInvocations(
  store: BusinessStore,
  runs: readonly RunningInvocation[],
  timeoutMs: number,
  signal: AbortSignal | undefined,
): Promise<readonly bigint[]> {
  return waitForInvocations(store, 'telegram', runs, timeoutMs, signal);
}

/** Returns the receipts of interrupted runs whose delivery provably never started to `pending`. */
export function restoreAbandonedReceipts(
  store: BusinessStore,
  runs: readonly RunningInvocation[],
  now = new Date(),
): void {
  restoreReceipts(store, 'telegram', runs, TELEGRAM_STOPPED_REASON, now);
}
