import { css } from '@tuuject/koi-react/styled-system/css';
import { ImageThumbnail } from '@/components/image-gallery/thumbnail.tsx';
import type { ImageGenerationRecord } from '@/lib/api/images.ts';
import { imageUrl } from '@/lib/api/images.ts';

export function OutputGrid({ generation }: { readonly generation: ImageGenerationRecord }) {
  if (generation.outputs.length === 0) {
    return null;
  }
  return (
    <div
      className={css({
        display: 'grid',
        gap: '2',
        gridTemplateColumns: 'repeat(2, minmax(0, 1fr))',
        md: { gridTemplateColumns: 'repeat(3, minmax(0, 1fr))' },
      })}
    >
      {generation.outputs.map((output) => (
        <a
          key={output.id}
          href={imageUrl(output.id)}
          target="_blank"
          rel="noreferrer"
          className={css({ display: 'block' })}
        >
          <ImageThumbnail
            assetId={output.id}
            alt={output.name}
            className={css({
              bg: 'surface-muted',
              aspectRatio: '1',
              width: '100%',
              borderRadius: 'xl',
              objectFit: 'cover',
            })}
          />
          <div className={css({ textStyle: 'small', color: 'text-muted', marginBlockStart: '1', truncate: true })}>
            {output.name}
          </div>
        </a>
      ))}
    </div>
  );
}
