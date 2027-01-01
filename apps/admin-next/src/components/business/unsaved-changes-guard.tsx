import { type ShouldBlockFn, useBlocker } from '@tanstack/react-router';
import { type ReactElement, useCallback, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useMountEffect } from '@/hooks/use-mount-effect';
import { ConfirmDialog } from './confirm-dialog';

/** Lets a held navigation go on, once. */
function GoOn({ leave }: { readonly leave: () => void }): null {
  useMountEffect(() => {
    leave();
    return undefined;
  });
  return null;
}

/**
 * Asks before a page with unsaved edits is left: a dialog for links, menus and
 * the browser's Back, and the browser's own prompt for a reload or a closed tab.
 *
 * `when` can turn false while the dialog is open, because a save that was
 * already running has stored the edits. Nothing is left to ask about then, so
 * the navigation goes on by itself.
 */
export function UnsavedChangesGuard({ when }: { readonly when: boolean }): ReactElement {
  const { t } = useTranslation();
  const [asking, setAsking] = useState(false);
  // Resolves the navigation the router is holding: `true` keeps it blocked.
  const held = useRef<((blocked: boolean) => void) | null>(null);
  const answer = useCallback((blocked: boolean): void => {
    held.current?.(blocked);
    held.current = null;
    setAsking(false);
  }, []);
  const shouldBlockFn = useCallback<ShouldBlockFn>(
    ({ current, next }) => {
      if (current.pathname === next.pathname) {
        // Back changes the address before the question is answered, so the browser's Forward can return here with
        // the dialog still open. That Back is over. Blocking it now would make the router step forward once more,
        // and with nowhere to step it would swallow the next Back instead.
        answer(false);
        return false;
      }
      return new Promise<boolean>((resolve) => {
        held.current = resolve;
        setAsking(true);
      });
    },
    [answer],
  );
  useBlocker({ shouldBlockFn, disabled: !when });
  return (
    <>
      {asking && !when ? <GoOn leave={() => answer(false)} /> : null}
      <ConfirmDialog
        open={asking && when}
        onOpenChange={(open) => {
          if (!open) {
            answer(true);
          }
        }}
        title={t('common.unsavedChanges.title')}
        description={t('common.unsavedChanges.description')}
        confirmText={t('common.unsavedChanges.leave')}
        cancelText={t('common.unsavedChanges.stay')}
        destructive
        pending={false}
        error={null}
        onConfirm={() => answer(false)}
      />
    </>
  );
}
