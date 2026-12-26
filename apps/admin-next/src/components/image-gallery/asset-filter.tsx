import type { ReactElement } from 'react';
import { useTranslation } from 'react-i18next';
import { ListSearchForm, QuerySelectField, QueryTextField } from '@/components/business';
import type { ImageAssetSource } from '@/lib/api/images.ts';

/** In the order the filter offers them. */
const SOURCES = ['generation', 'chat', 'upload', 'tool'] as const satisfies readonly ImageAssetSource[];

/** Applied conditions; an empty value does not narrow the list. */
export type ImageAssetFilter = { readonly search: string; readonly source: ImageAssetSource | '' };

export const EMPTY_ASSET_FILTER: ImageAssetFilter = { search: '', source: '' };

/** Reads conditions from the URL or a form, where the source can be any text. */
export function toImageAssetFilter(values: { readonly search: string; readonly source: string }): ImageAssetFilter {
  return { search: values.search, source: SOURCES.find((source) => source === values.source) ?? '' };
}

export function useSourceLabels(): Readonly<Record<ImageAssetSource, string>> {
  const { t } = useTranslation();
  return {
    generation: t('image.gallery.sourceGeneration'),
    chat: t('image.gallery.sourceChat'),
    upload: t('image.gallery.sourceUpload'),
    tool: t('image.gallery.sourceTool'),
  };
}

/** The list pages' filter card, for a list of image assets on a page or in a dialog. */
export function ImageAssetFilterForm({
  value,
  onSearch,
  compact = false,
}: {
  readonly value: ImageAssetFilter;
  readonly onSearch: (value: ImageAssetFilter) => void;
  readonly compact?: boolean;
}): ReactElement {
  const { t } = useTranslation();
  const labels = useSourceLabels();
  return (
    <ListSearchForm<Record<keyof ImageAssetFilter, string>>
      value={value}
      emptyValue={EMPTY_ASSET_FILTER}
      compact={compact}
      onSearch={(next) => onSearch(toImageAssetFilter(next))}
    >
      {({ draft, change }) => (
        <>
          <QueryTextField
            label={t('image.gallery.search')}
            value={draft.search}
            onChange={(search) => change({ search })}
          />
          <QuerySelectField
            label={t('image.gallery.source')}
            value={draft.source}
            onChange={(source) => change({ source })}
            options={SOURCES.map((source) => ({ value: source, label: labels[source] }))}
          />
        </>
      )}
    </ListSearchForm>
  );
}
