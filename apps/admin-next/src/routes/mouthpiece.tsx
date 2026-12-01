import { createFileRoute } from '@tanstack/react-router';
import MouthpiecePage from '@/pages/mouthpiece';

export const Route = createFileRoute('/mouthpiece')({
  component: MouthpiecePage,
});
