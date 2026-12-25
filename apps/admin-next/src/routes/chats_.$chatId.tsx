import { createFileRoute } from '@tanstack/react-router';
import type { ReactElement } from 'react';
import { ChatOptionsPage } from '@/pages/chat-options';

export const Route = createFileRoute('/chats_/$chatId')({
  component: ChatOptionsRoute,
  // The host is the search parameter the row menu already uses: Telegram omits it.
  validateSearch: (search: Record<string, unknown>) => ({
    host: typeof search.host === 'string' ? search.host : undefined,
  }),
});

function ChatOptionsRoute(): ReactElement {
  const { chatId } = Route.useParams();
  const { host } = Route.useSearch();
  return <ChatOptionsPage host={host === 'discord' ? 'discord' : 'telegram'} chatId={chatId} />;
}
