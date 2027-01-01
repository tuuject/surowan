import { Button } from '@tuuject/koi-react/button';
import { css } from '@tuuject/koi-react/styled-system/css';
import type { ReactElement, ReactNode } from 'react';
import { ActionBar } from '@/components/sectioned-page';
import type { LeaveHold } from '@/hooks/use-leave-hold';
import { UnsavedChangesGuard } from './unsaved-changes-guard';

/**
 * The save bar at the bottom of a long settings form, drawn on the sectioned page skeleton's
 * ActionBar: sticky rather than fixed, so it floats over the sections while they scroll and
 * settles into its own space after the last one. It also asks before the page is left with unsaved edits.
 */
export function FormActionBar({
  unsaved,
  leave,
  status,
  statusId,
  error,
  submitLabel,
  submittingLabel,
  submitting,
  submitDisabled = false,
  submitType = 'submit',
  form,
  onSubmit,
  discardLabel,
  onDiscard,
  discardDisabled = false,
}: {
  /** Whether leaving the page now would lose edits; invalid ones count too. */
  readonly unsaved: boolean;
  /** From `useLeaveHold` next to the save, whose success calls `leave.goOn()`. */
  readonly leave: LeaveHold;
  /** What is pending: "3 unsaved changes", "Nothing to save", a validation hint. */
  readonly status: ReactNode;
  /** Names the status so the submit button can be described by it (what blocks or awaits the save). */
  readonly statusId?: string;
  /** Why the last save failed; the edits stay in the form. */
  readonly error?: ReactNode;
  readonly submitLabel: string;
  readonly submittingLabel?: string;
  readonly submitting: boolean;
  readonly submitDisabled?: boolean;
  readonly submitType?: 'submit' | 'button';
  /** The form the submit button submits; the bar sits outside it, on the page skeleton. */
  readonly form?: string;
  readonly onSubmit?: () => void;
  readonly discardLabel?: string;
  readonly onDiscard?: () => void;
  readonly discardDisabled?: boolean;
}): ReactElement {
  return (
    <ActionBar>
      <div className={css({ flex: '1 1 auto', minWidth: '0', paddingInline: '4' })}>
        {/* Always mounted, so screen readers hear the status change. */}
        <span role="status" id={statusId} className={css({ color: 'text-muted' })}>
          {status}
        </span>
        {error === undefined || error === null ? null : (
          <p role="alert" className={css({ margin: '0', color: 'error-fg', overflowWrap: 'anywhere' })}>
            {error}
          </p>
        )}
      </div>
      <div className={css({ display: 'flex', gap: '2', marginInlineStart: 'auto' })}>
        {discardLabel === undefined || onDiscard === undefined ? null : (
          <Button variant="ghost" color="secondary" disabled={discardDisabled || submitting} onClick={onDiscard}>
            {discardLabel}
          </Button>
        )}
        <Button
          type={submitType}
          form={form}
          loading={submitting}
          {...(submittingLabel === undefined ? {} : { loadingLabel: submittingLabel })}
          disabled={submitDisabled}
          aria-describedby={statusId}
          {...(onSubmit === undefined ? {} : { onClick: onSubmit })}
        >
          {submitLabel}
        </Button>
      </div>
      <UnsavedChangesGuard when={unsaved} leave={leave} />
    </ActionBar>
  );
}
