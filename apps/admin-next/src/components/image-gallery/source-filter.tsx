import { Select } from '@tuuject/koi-react/select';
import type { ReactElement } from 'react';
import { useTranslation } from 'react-i18next';
import type { ImageAssetSource } from '@/lib/api/images.ts';

/** In the order the filter offers them. */
const SOURCES = ['generation', 'chat', 'upload', 'tool'] as const satisfies readonly ImageAssetSource[];

/** One source, or every source when empty. */
export type SourceFilterValue = ImageAssetSource | '';

export function useSourceLabels(): Readonly<Record<ImageAssetSource, string>> {
  const { t } = useTranslation();
  return {
    generation: t('image.gallery.sourceGeneration'),
    chat: t('image.gallery.sourceChat'),
    upload: t('image.gallery.sourceUpload'),
    tool: t('image.gallery.sourceTool'),
  };
}

/** Narrows a list of image assets by how each picture entered the library. */
export function SourceFilter({
  value,
  onChange,
  className,
}: {
  readonly value: SourceFilterValue;
  readonly onChange: (value: SourceFilterValue) => void;
  readonly className: string;
}): ReactElement {
  const { t } = useTranslation();
  const labels = useSourceLabels();
  return (
    <Select
      aria-label={t('image.gallery.source')}
      className={className}
      value={value}
      onChange={(event) => onChange(SOURCES.find((source) => source === event.target.value) ?? '')}
      options={[
        { value: '', label: t('image.gallery.allSources') },
        ...SOURCES.map((source) => ({ value: source, label: labels[source] })),
      ]}
    />
  );
}
