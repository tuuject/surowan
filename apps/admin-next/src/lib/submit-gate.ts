/** Longer than any system's double-click interval, shorter than deciding to run something again. */
const REPEAT_WINDOW_MS = 1_000;

export interface SubmitGate {
  /** Whether an activation at `at` (its `event.timeStamp`) may submit; the caller must report back through `settle`. */
  readonly enter: (at: number) => boolean;
  /** The submission ended. After a failure the next activation counts as a retry, however soon it comes. */
  readonly settle: (succeeded: boolean) => void;
}

/**
 * Turns one gesture into one submission, for actions that cost money each time.
 *
 * Disabling the button while the request runs is not enough: a local server
 * answers faster than a double click, so the second click finds the button
 * enabled again, and a held Enter key keeps pressing it. Each of those would
 * carry its own idempotency key, so the server cannot tell them from a real
 * second run. A run of activations therefore counts as one until it pauses for
 * `REPEAT_WINDOW_MS`.
 */
export function createSubmitGate(): SubmitGate {
  let submitting = false;
  let last = Number.NEGATIVE_INFINITY;
  return {
    enter: (at) => {
      const repeated = submitting || at - last < REPEAT_WINDOW_MS;
      last = at;
      if (repeated) {
        return false;
      }
      submitting = true;
      return true;
    },
    settle: (succeeded) => {
      submitting = false;
      if (!succeeded) {
        last = Number.NEGATIVE_INFINITY;
      }
    },
  };
}
