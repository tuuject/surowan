import { deepEqual, type ShouldBlockFn, useBlocker, useMatch } from '@tanstack/react-router';
import { type ReactElement, useCallback, useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { LeaveHold } from '@/hooks/use-leave-hold';
import { useMountEffect } from '@/hooks/use-mount-effect';
import { ConfirmDialog } from './confirm-dialog';

/**
 * Asks before a page with unsaved edits is left: a dialog for links, menus and
 * the browser's Back, and the browser's own prompt for a reload or a closed tab.
 */
export function UnsavedChangesGuard({
  when,
  ...question
}: LeaveQuestionProps & { readonly when: boolean }): ReactElement | null {
  return when ? <LeaveQuestion {...question} /> : null;
}

interface LeaveQuestionProps {
  readonly leave: LeaveHold;
  /** Names what is left when that is less than the page. */
  readonly title?: string;
  /**
   * For a page that edits one of several things and keeps the choice in the address: which one a search names.
   * Choosing another one is asked about like leaving the page. Keep the function stable.
   */
  readonly subjectOf?: (search: Record<string, unknown>) => string;
}

/** Mounted exactly while the page has something to lose. */
function LeaveQuestion({ leave, title, subjectOf }: LeaveQuestionProps): ReactElement {
  const { t } = useTranslation();
  const [asking, setAsking] = useState(false);
  // The route, not the path: `/harness/` and `/Harness` show the same page.
  const page = useMatch({ strict: false, select: (match): string | undefined => match.routeId });
  const shouldBlockFn = useCallback<ShouldBlockFn>(
    ({ current, next }) => {
      if (current.routeId !== page) {
        // The page was left already and only stays on screen until the next one has loaded.
        return false;
      }
      if (
        next.routeId === page &&
        deepEqual(current.params, next.params) &&
        subjectOf?.(current.search) === subjectOf?.(next.search)
      ) {
        // Back changes the address before the question is answered, so the browser's Forward can return here with
        // the dialog still open. That Back is over. Blocking it now would make the router step forward once more,
        // and with nowhere to step it would swallow the next Back instead.
        leave.goOn();
        return false;
      }
      return new Promise<boolean>((resolve) => {
        leave.hold((blocked) => {
          setAsking(false);
          resolve(blocked);
        });
        setAsking(true);
      });
    },
    [leave, page, subjectOf],
  );
  useBlocker({ shouldBlockFn });
  // The question can lose its reason while it is open: the save behind it ended, or a refresh replaced the form. A
  // save that worked has let the navigation go on by now. Otherwise the page stays, with whatever it has to report.
  useMountEffect(() => leave.stay);
  return (
    <ConfirmDialog
      open={asking}
      onOpenChange={(open) => {
        if (!open) {
          leave.stay();
        }
      }}
      title={title ?? t('common.unsavedChanges.title')}
      description={t('common.unsavedChanges.description')}
      confirmText={t('common.unsavedChanges.leave')}
      cancelText={t('common.unsavedChanges.stay')}
      destructive
      pending={false}
      error={null}
      onConfirm={leave.goOn}
    />
  );
}
