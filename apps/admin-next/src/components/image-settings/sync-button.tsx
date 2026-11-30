import { useQueryClient } from '@tanstack/react-query';
import { Button } from '@tuuject/koi-react/button';
import type { ReactElement } from 'react';
import { useTranslation } from 'react-i18next';
import { SyncIcon } from '@/components/icons';
import type { EditableModel } from '@/components/image-settings/shared.ts';
import { type EndpointFetch, type SyncResult, syncModelCapabilities } from '@/components/image-settings/sync.ts';
import { getImageModelEndpoints } from '@/lib/api/images.ts';
import { errorMessage } from '@/lib/errors';
import { toast } from '@/lib/toast.ts';

/**
 * 同步能力: read every saved model's endpoint from OpenRouter and merge its
 * current capabilities into the draft. Each distinct upstream model is read
 * once, through the same cache key the model picker uses, so the two share one
 * entry; the read itself is always fresh, because the point is to see what
 * changed upstream. Nothing is saved here — the draft becomes dirty and the
 * page's own 保存并应用 applies it.
 */
export function SyncCapabilitiesButton({
  models,
  setModels,
  onResults,
  syncing,
  onSyncingChange,
  disabled,
}: {
  readonly models: readonly EditableModel[];
  readonly setModels: (models: EditableModel[]) => void;
  readonly onResults: (results: readonly SyncResult[]) => void;
  /** Owned by the page: while true the draft is frozen, so the merge lands on the rows it read. */
  readonly syncing: boolean;
  readonly onSyncingChange: (syncing: boolean) => void;
  /** True while the draft is saving: the rows it would rewrite are in flight. */
  readonly disabled: boolean;
}): ReactElement {
  const { t } = useTranslation();
  const queryClient = useQueryClient();

  async function sync(): Promise<void> {
    onSyncingChange(true);
    try {
      const upstreamModels = [...new Set(models.map((model) => model.upstreamModel))];
      const entries = await Promise.all(
        upstreamModels.map(async (upstreamModel): Promise<[string, EndpointFetch]> => {
          try {
            const data = await queryClient.fetchQuery({
              queryKey: ['image-model-endpoints', upstreamModel],
              queryFn: () => getImageModelEndpoints(upstreamModel),
              staleTime: 0,
            });
            return [upstreamModel, { ok: true, endpoints: data.endpoints }];
          } catch (error) {
            return [upstreamModel, { ok: false, error: errorMessage(error) }];
          }
        }),
      );
      const fetches = new Map(entries);
      const merged = syncModelCapabilities(models, fetches);
      // One merge, applied as computed: the page freezes saving and the model
      // fieldset while this runs, so results and draft describe the same rows.
      setModels(merged.models);
      onResults(merged.results);
      const updated = merged.results.filter((result) => result.status === 'updated').length;
      if (updated > 0) {
        toast.success(t('image.settings.syncDone', { count: updated }));
      } else if (merged.results.some((result) => result.status !== 'unchanged')) {
        toast.info(t('image.settings.syncBlocked'));
      } else {
        toast.info(t('image.settings.syncUpToDate'));
      }
    } finally {
      onSyncingChange(false);
    }
  }

  return (
    <Button
      variant="outline"
      color="secondary"
      iconStart={<SyncIcon />}
      disabled={disabled || models.length === 0}
      loading={syncing}
      loadingLabel={t('image.settings.syncingCapabilities')}
      onClick={() => void sync()}
    >
      {t('image.settings.syncCapabilities')}
    </Button>
  );
}
