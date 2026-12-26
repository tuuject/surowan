import { createFileRoute } from '@tanstack/react-router';
import { listQuerySearch } from '@/lib/list-query';
import ImageAssetsPage from '@/pages/image-assets';

export const Route = createFileRoute('/image-assets')({
  component: ImageAssetsPage,
  validateSearch: listQuerySearch,
});
