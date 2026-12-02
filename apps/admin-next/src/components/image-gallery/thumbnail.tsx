import { css, cx } from '@tuuject/koi-react/styled-system/css';
import { type ReactNode, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { MediaIcon } from '@/components/icons';
import { imageUrl } from '@/lib/api/images.ts';

interface ThumbnailProps {
  readonly assetId: string;
  readonly alt: string;
  readonly className: string;
  readonly loading?: 'eager' | 'lazy';
  readonly failure?: ReactNode;
}

/** Prefer the small rendition. Retry with the original only once per asset. */
export function ImageThumbnail(props: ThumbnailProps) {
  return <Thumbnail key={props.assetId} {...props} />;
}

function Thumbnail({ assetId, alt, className, loading, failure }: ThumbnailProps) {
  const [attempt, setAttempt] = useState<'preview' | 'original' | 'failed'>('preview');
  const { t } = useTranslation();
  if (attempt === 'failed') {
    return (
      failure ?? (
        <span
          data-image-preview-failed
          role="img"
          aria-label={alt || undefined}
          aria-hidden={alt === '' || undefined}
          title={t('image.gallery.previewUnavailable')}
          className={cx(className, css({ display: 'grid', placeItems: 'center', color: 'text-muted' }))}
        >
          <MediaIcon />
        </span>
      )
    );
  }
  return (
    <img
      key={attempt}
      src={imageUrl(assetId, attempt)}
      alt={alt}
      loading={loading}
      className={className}
      onError={() => setAttempt(attempt === 'preview' ? 'original' : 'failed')}
    />
  );
}
