import { Button } from '@tuuject/koi-react/button';
import { css } from '@tuuject/koi-react/styled-system/css';
import { useCallback, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { RemoveRefButton } from './remove-ref-button.tsx';

/**
 * The referenced-prompt strip, derived from the prompt text by the page: one
 * entry per distinct referenced prompt asset, in order of first appearance,
 * preloading the text that asset expands to. Removing an entry removes every
 * token of that asset, so the text stays the single source of truth.
 */

export interface PromptRefEntry {
  readonly id: string;
  readonly name: string | undefined;
  /** The asset's body, once its lookup resolved. */
  readonly body: string | undefined;
  readonly missing: boolean;
}

const expandedBodyClass = css({
  margin: '0',
  textStyle: 'small',
  color: 'text-muted',
  whiteSpace: 'pre-wrap',
  overflowWrap: 'anywhere',
});
const clampedBodyClass = css({
  margin: '0',
  textStyle: 'small',
  color: 'text-muted',
  lineClamp: '3',
  overflowWrap: 'anywhere',
});

export function ReferencedPrompts({
  entries,
  onRemove,
}: {
  readonly entries: readonly PromptRefEntry[];
  readonly onRemove: (id: string) => void;
}) {
  const { t } = useTranslation();
  if (entries.length === 0) {
    return null;
  }
  return (
    <div className={css({ display: 'flex', flexDirection: 'column', gap: '2' })}>
      <h3 className={css({ margin: '0', textStyle: 'label' })}>{t('image.generate.referencedPrompts')}</h3>
      <ul
        aria-label={t('image.generate.referencedPrompts')}
        className={css({
          display: 'flex',
          flexWrap: 'wrap',
          gap: '2',
          margin: '0',
          padding: '0',
          listStyle: 'none',
        })}
      >
        {entries.map((entry) => (
          <ReferencedPromptEntry key={entry.id} entry={entry} onRemove={onRemove} />
        ))}
      </ul>
    </div>
  );
}

function ReferencedPromptEntry({
  entry,
  onRemove,
}: {
  readonly entry: PromptRefEntry;
  readonly onRemove: (id: string) => void;
}) {
  const { t } = useTranslation();
  const [expanded, setExpanded] = useState(false);
  // Whether the clamped preview really hides text. A character count lies at this
  // width (a CJK body of ~90 characters already wraps past three lines), so the
  // paragraph itself is measured; the observer re-measures on a width change.
  const [overflowing, setOverflowing] = useState(false);
  const measure = useCallback((node: HTMLParagraphElement | null): (() => void) | undefined => {
    if (node === null) {
      return undefined;
    }
    const update = () => setOverflowing(node.scrollHeight > node.clientHeight + 1);
    update();
    const observer = new ResizeObserver(update);
    observer.observe(node);
    return () => observer.disconnect();
  }, []);
  // A loading line first; the "missing" label only once the lookup actually failed.
  const title = entry.missing
    ? t('image.generate.referencedMissing')
    : (entry.name ?? t('image.generate.referencedLoading'));
  const body = entry.body;
  const toggle = body !== undefined && (overflowing || expanded);
  return (
    <li
      className={css({
        display: 'flex',
        alignItems: 'flex-start',
        gap: '2',
        minWidth: '0',
        flexGrow: '1',
        flexBasis: '20rem',
        maxWidth: '24rem',
        borderWidth: '1px',
        borderColor: 'border',
        borderRadius: 'lg',
        padding: '2',
      })}
    >
      <div className={css({ display: 'flex', minWidth: '0', flex: '1', flexDirection: 'column', gap: '1' })}>
        <span className={css({ textStyle: 'label', overflowWrap: 'anywhere' })}>{title}</span>
        {body === undefined ? null : expanded ? (
          <p className={expandedBodyClass}>{body}</p>
        ) : (
          <p ref={measure} className={clampedBodyClass}>
            {body}
          </p>
        )}
        {toggle ? (
          <Button
            size="sm"
            variant="ghost"
            color="secondary"
            className={css({ alignSelf: 'flex-start' })}
            onClick={() => setExpanded((current) => !current)}
          >
            {expanded ? t('image.generate.collapse') : t('image.generate.expand')}
          </Button>
        ) : null}
      </div>
      <RemoveRefButton
        label={t('image.generate.removeReference', { name: title })}
        onClick={() => onRemove(entry.id)}
      />
    </li>
  );
}
