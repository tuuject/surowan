import { Empty } from '@tuuject/koi-react/empty';
import { Skeleton } from '@tuuject/koi-react/skeleton';
import { css, cx } from '@tuuject/koi-react/styled-system/css';
import type { ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { ImageThumbnail } from './thumbnail.tsx';

const grid = css({
  display: 'grid',
  gridTemplateColumns: { base: 'repeat(2, minmax(0, 1fr))', md: 'repeat(auto-fill, minmax(220px, 1fr))' },
  gap: { base: '3', md: '5' },
});
const preview = css({ aspectRatio: '1', width: '100%', borderRadius: 'xl' });

export function ImageGrid<T extends { readonly id: string }>({
  items,
  loading,
  emptyText,
  renderItem,
}: {
  readonly items: readonly T[];
  readonly loading: boolean;
  readonly emptyText: string;
  readonly renderItem: (item: T) => ReactNode;
}) {
  const { t } = useTranslation();
  if (loading) {
    return (
      <div role="status" aria-busy="true" className={grid}>
        <span className={css({ srOnly: true })}>{t('common.loading')}</span>
        {Array.from({ length: 6 }, (_, index) => (
          // biome-ignore lint/suspicious/noArrayIndexKey: static skeleton shapes do not reorder
          <Skeleton key={index} className={preview} />
        ))}
      </div>
    );
  }
  if (items.length === 0) {
    return <Empty title={emptyText} variant="plain" />;
  }
  return (
    <ul className={grid}>
      {items.map((item) => (
        <li key={item.id} className={css({ minWidth: '0' })}>
          {renderItem(item)}
        </li>
      ))}
    </ul>
  );
}

export function GalleryPlaceholder({ children }: { readonly children: ReactNode }) {
  return (
    <div
      className={cx(
        preview,
        css({
          display: 'grid',
          placeItems: 'center',
          padding: '2',
          bg: 'surface-muted',
          color: 'text-muted',
          textAlign: 'center',
          overflowWrap: 'anywhere',
        }),
      )}
    >
      {children}
    </div>
  );
}

export function GalleryImage({ assetId, alt }: { readonly assetId: string; readonly alt: string }) {
  const { t } = useTranslation();
  return (
    <ImageThumbnail
      assetId={assetId}
      alt={alt}
      loading="lazy"
      className={cx(preview, css({ display: 'block', objectFit: 'contain', bg: 'surface-muted' }))}
      failure={<GalleryPlaceholder>{t('image.gallery.previewUnavailable')}</GalleryPlaceholder>}
    />
  );
}
