import { useState } from 'react';

/**
 * The navigation the router holds while a page with unsaved edits asks whether to leave.
 *
 * It belongs to whatever owns the save, not to the form. A form keyed by the file's revision is replaced after a save
 * that worked, after one that failed and by a background refresh alike, so the form going away says nothing about the
 * edits. Only the save knows that they are safe, and only then may the navigation go on without an answer.
 */
export interface LeaveHold {
  /** Called by the question: `resolve(true)` tells the router to stay on the page. */
  readonly hold: (resolve: (blocked: boolean) => void) => void;
  readonly stay: () => void;
  /** Also called by a successful save. Does nothing when no navigation is held. */
  readonly goOn: () => void;
}

function createLeaveHold(): LeaveHold {
  let held: ((blocked: boolean) => void) | null = null;
  const answer = (blocked: boolean): void => {
    const resolve = held;
    held = null;
    resolve?.(blocked);
  };
  return {
    hold: (resolve) => {
      held = resolve;
    },
    stay: () => answer(true),
    goOn: () => answer(false),
  };
}

export function useLeaveHold(): LeaveHold {
  const [leave] = useState(createLeaveHold);
  return leave;
}
