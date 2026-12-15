import { createFileRoute } from '@tanstack/react-router';
import { listQuerySearch } from '@/lib/list-query';
import CostsPage from '@/pages/costs';

export const Route = createFileRoute('/costs')({
  component: CostsPage,
  validateSearch: listQuerySearch,
});
