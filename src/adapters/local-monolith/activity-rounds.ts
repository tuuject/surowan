/**
 * The "working" indicator a chat host keeps fresh while the bot works, shared by
 * the hosts whose platform shows one (Telegram's chat action, Discord's typing).
 *
 * One round per conversation: repeats refresh the same round, a model-requested
 * (`until_stop`) round takes over a runtime-started (`until_delivery`) one, and
 * a round stops on its own at the policy's cap. What a ping means on the wire is
 * the host's `ping`; everything else here is the same on every platform.
 */

import { conversationKey, type ImConversationRef } from '../../platform/im-host/identity.ts';
import type { ActivityLifetime, ImActivity } from '../../platform/im-host/index.ts';
import type { ImDeliveryTarget } from '../../platform/im-host/policy.ts';

export interface ActivityRoundsOptions {
  /**
   * The function that shows the indicator once, resolved at every start (a
   * host whose wire can lose its indicator, or whose connection is not there
   * right now, answers differently over time). Cosmetic: a rejection is
   * swallowed. `undefined` means no round starts.
   */
  readonly pingFor: () => ((target: ImDeliveryTarget, signal: AbortSignal) => Promise<void>) | undefined;
  /** Refresh interval and cap used when the target's policy states none. */
  readonly refreshMs: number;
  readonly capMs: number;
  /** Injectable for tests; millisecond clock. */
  readonly now?: () => number;
}

export interface ActivityRounds {
  readonly activity: ImActivity;
  /** Ends the round of a conversation that just published, if it was a runtime-started one. */
  readonly endDeliveryRound: (conversation: ImConversationRef) => void;
}

export function createActivityRounds(options: ActivityRoundsOptions): ActivityRounds {
  const now = options.now ?? (() => Date.now());
  const rounds = new Map<
    string,
    { readonly controller: AbortController; readonly lifetime: ActivityLifetime; readonly stop: () => void }
  >();

  function stopRound(key: string): void {
    const round = rounds.get(key);
    if (round === undefined) {
      return;
    }
    rounds.delete(key);
    round.stop();
  }

  const activity: ImActivity = {
    start: (target, lifetime) => {
      const key = conversationKey(target.conversation);
      const existing = rounds.get(key);
      if (existing !== undefined) {
        // A model-requested status outlives sends, so it replaces a mention
        // round with a fresh one of its own.
        if (existing.lifetime !== 'until_delivery' || lifetime !== 'until_stop') {
          return;
        }
        stopRound(key);
      }
      const ping = options.pingFor();
      if (ping === undefined || target.policy.activity.kind === 'none') {
        return;
      }
      const controller = new AbortController();
      const expiresAt = now() + (target.policy.activity.capMs ?? options.capMs);
      const refreshMs = target.policy.activity.refreshMs ?? options.refreshMs;
      const tick = (): void => {
        void Promise.resolve()
          .then(() => {
            if (controller.signal.aborted || now() >= expiresAt) {
              return undefined;
            }
            return ping(target, controller.signal);
          })
          .catch(() => undefined);
      };
      tick();
      const refresh = setInterval(tick, refreshMs);
      const cap = setTimeout(() => stopRound(key), Math.max(0, expiresAt - now()));
      refresh.unref?.();
      cap.unref?.();
      rounds.set(key, {
        controller,
        lifetime,
        stop: () => {
          clearInterval(refresh);
          clearTimeout(cap);
          controller.abort();
        },
      });
    },
    stop: (conversation) => stopRound(conversationKey(conversation)),
    stopAll: () => {
      for (const key of [...rounds.keys()]) {
        stopRound(key);
      }
    },
  };

  return {
    activity,
    endDeliveryRound: (conversation) => {
      const key = conversationKey(conversation);
      if (rounds.get(key)?.lifetime === 'until_delivery') {
        stopRound(key);
      }
    },
  };
}
