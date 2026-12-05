import { createFileRoute } from '@tanstack/react-router';
import DiscordPage from '@/pages/discord';

export const Route = createFileRoute('/discord')({
  component: DiscordPage,
});
