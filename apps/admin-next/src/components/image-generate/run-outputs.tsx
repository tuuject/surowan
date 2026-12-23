import { useQuery } from '@tanstack/react-query';
import { css } from '@tuuject/koi-react/styled-system/css';
import { useTranslation } from 'react-i18next';
import { getImageGeneration, type ImageGenerationRecord } from '@/lib/api/images.ts';
import { OutputGrid } from './output-grid.tsx';
import { isActive, outputSlots } from './output-slots.ts';

/** Each image is its own upstream call of many seconds, so this is well under one image's time. */
const PROGRESS_POLL_MS = 2_000;

/**
 * This run's outputs, followed until the generation settles. The submit
 * response is only its first moment (queued, nothing made yet), so it stands in
 * until the first read lands and the reads take over from there.
 */
export function RunOutputs({ submitted }: { readonly submitted: ImageGenerationRecord }) {
  const { t } = useTranslation();
  const progress = useQuery({
    queryKey: ['image-generation', submitted.id],
    queryFn: () => getImageGeneration(submitted.id),
    refetchInterval: (query) => (isActive(query.state.data ?? submitted) ? PROGRESS_POLL_MS : false),
  });
  const generation = progress.data ?? submitted;
  const active = isActive(generation);
  const slots = outputSlots(generation);
  const counts = { done: slots.filter((slot) => slot.state === 'done').length, total: slots.length };
  // A failed read replaces the line instead of adding one, so the tiles below never move.
  const line = progress.isError ? t('image.generate.progressUnreadable') : t('image.generate.progressActive', counts);
  return (
    <div className={css({ display: 'flex', flexDirection: 'column', gap: '3' })}>
      <p role="status" className={css({ margin: '0', color: 'text-muted' })}>
        {active ? line : t('image.generate.progressSettled', counts)}
      </p>
      <OutputGrid slots={slots} />
    </div>
  );
}
