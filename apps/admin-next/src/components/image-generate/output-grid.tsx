import { Spinner } from '@tuuject/koi-react/spinner';
import { css } from '@tuuject/koi-react/styled-system/css';
import type { ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { GalleryPlaceholder } from '@/components/image-gallery/grid.tsx';
import { ImageThumbnail } from '@/components/image-gallery/thumbnail.tsx';
import { imageUrl } from '@/lib/api/images.ts';
import type { OutputSlot } from './output-slots.ts';

/** One tile per requested image; each keeps its place and size from waiting to finished. */
export function OutputGrid({ slots }: { readonly slots: readonly OutputSlot[] }) {
  return (
    <ul
      className={css({
        display: 'grid',
        gap: '2',
        gridTemplateColumns: 'repeat(2, minmax(0, 1fr))',
        md: { gridTemplateColumns: 'repeat(3, minmax(0, 1fr))' },
      })}
    >
      {slots.map((slot, index) => (
        // biome-ignore lint/suspicious/noArrayIndexKey: a slot is its position in the request and never moves
        <li key={index} className={css({ minWidth: '0' })}>
          <Slot slot={slot} />
        </li>
      ))}
    </ul>
  );
}

function Slot({ slot }: { readonly slot: OutputSlot }) {
  const { t } = useTranslation();
  switch (slot.state) {
    case 'waiting':
      return (
        <>
          <GalleryPlaceholder>{null}</GalleryPlaceholder>
          <Caption>{t('image.generate.slotWaiting')}</Caption>
        </>
      );
    case 'running':
      return (
        <>
          <GalleryPlaceholder>
            <Spinner />
          </GalleryPlaceholder>
          <Caption>{t('image.generate.slotRunning')}</Caption>
        </>
      );
    case 'failed':
      return (
        <>
          <GalleryPlaceholder>{slot.reason ?? t('image.generate.slotFailedUnknown')}</GalleryPlaceholder>
          <Caption>{t('image.generate.slotFailed')}</Caption>
        </>
      );
    case 'done':
      return (
        <a href={imageUrl(slot.output.id)} target="_blank" rel="noreferrer" className={css({ display: 'block' })}>
          <ImageThumbnail
            assetId={slot.output.id}
            alt={slot.output.name}
            className={css({
              bg: 'surface-muted',
              aspectRatio: '1',
              width: '100%',
              borderRadius: 'xl',
              objectFit: 'cover',
            })}
          />
          <Caption>{slot.output.name}</Caption>
        </a>
      );
  }
}

function Caption({ children }: { readonly children: ReactNode }) {
  return (
    <div className={css({ textStyle: 'small', color: 'text-muted', marginBlockStart: '1', truncate: true })}>
      {children}
    </div>
  );
}
