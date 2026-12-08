import { createFileRoute } from '@tanstack/react-router';
import ImageGeneratePage from '@/pages/image-generate';

const GENERATION_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export const Route = createFileRoute('/image-generate')({
  component: ImageGeneratePage,
  // `from` names the generation to reuse; anything that is not a plausible id is ignored.
  validateSearch: (search: Record<string, unknown>): { from?: string } =>
    typeof search.from === 'string' && GENERATION_ID.test(search.from) ? { from: search.from.toLowerCase() } : {},
});
