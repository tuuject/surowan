import { css } from '@tuuject/koi-react/styled-system/css';
import { useTranslation } from 'react-i18next';
import { ImageThumbnail } from '@/components/image-gallery/thumbnail.tsx';
import { RemoveRefButton } from './remove-ref-button.tsx';

/**
 * The referenced-image strip, derived from the prompt text by the page: one
 * entry per distinct referenced asset, in order of first appearance, with the
 * number the image model will see (`图 N`). Removing an entry removes every
 * token of that asset from the text, so the text stays the single source of
 * truth. The page resolves the names because the editor's chips need the same
 * lookups.
 */

export interface ImageRefEntry {
  readonly id: string;
  /** 1-based, in order of first appearance in the text. */
  readonly ordinal: number;
  readonly name: string | undefined;
  readonly missing: boolean;
}

export function ReferencedStrip({
  entries,
  onRemove,
}: {
  readonly entries: readonly ImageRefEntry[];
  readonly onRemove: (id: string) => void;
}) {
  const { t } = useTranslation();
  if (entries.length === 0) {
    return null;
  }
  return (
    <div className={css({ display: 'flex', flexDirection: 'column', gap: '2' })}>
      <h3 className={css({ margin: '0', textStyle: 'label' })}>{t('image.generate.referencedImages')}</h3>
      <ul
        aria-label={t('image.generate.referencedImages')}
        className={css({ display: 'flex', flexWrap: 'wrap', gap: '2', margin: '0', padding: '0', listStyle: 'none' })}
      >
        {entries.map((entry) => (
          <ReferencedEntry key={entry.id} entry={entry} onRemove={onRemove} />
        ))}
      </ul>
    </div>
  );
}

function ReferencedEntry({
  entry,
  onRemove,
}: {
  readonly entry: ImageRefEntry;
  readonly onRemove: (id: string) => void;
}) {
  const { t } = useTranslation();
  // A loading line first; the "missing" label only once the lookup actually failed.
  const title = entry.missing
    ? t('image.generate.referencedMissing')
    : (entry.name ?? t('image.generate.referencedLoading'));
  return (
    <li
      className={css({
        display: 'flex',
        alignItems: 'center',
        gap: '2',
        borderWidth: '1px',
        borderColor: 'border',
        borderRadius: 'lg',
        padding: '2',
      })}
    >
      <ImageThumbnail
        assetId={entry.id}
        alt={title}
        className={css({
          bg: 'surface-muted',
          height: 'control-lg',
          width: 'control-lg',
          borderRadius: 'lg',
          objectFit: 'cover',
        })}
      />
      <div className={css({ display: 'flex', flexDirection: 'column', minWidth: '0' })}>
        <span className={css({ textStyle: 'label', truncate: true })}>{title}</span>
        <span className={css({ textStyle: 'small', color: 'text-muted' })}>
          {t('image.generate.referencedOrdinal', { ordinal: entry.ordinal })}
        </span>
      </div>
      <RemoveRefButton
        label={t('image.generate.removeReference', { name: title })}
        onClick={() => onRemove(entry.id)}
      />
    </li>
  );
}
