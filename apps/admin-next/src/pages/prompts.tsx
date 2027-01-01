import { useQuery } from '@tanstack/react-query';
import { Alert } from '@tuuject/koi-react/alert';
import { Button } from '@tuuject/koi-react/button';
import { css } from '@tuuject/koi-react/styled-system/css';
import type { ReactElement } from 'react';
import { useTranslation } from 'react-i18next';
import { ListPageHeader } from '@/components/business';
import { PromptDetail } from '@/components/prompts/prompt-detail';
import { PromptScopeRail } from '@/components/prompts/prompt-scope-rail';
import { errorMessage } from '@/lib/errors';
import { chatQuery, useListQuery } from '@/lib/list-query';
import { chatsQuery } from '@/lib/queries';

const EMPTY_SCOPE = { chat: '', search: '' };

export default function PromptsPage(): ReactElement {
  const { t } = useTranslation();
  // Group prompts are kept per Telegram chat id, so this page lists Telegram's chats only.
  const chats = useQuery(chatsQuery('telegram'));
  const query = useListQuery(EMPTY_SCOPE);
  const chat = chatQuery(query.value.chat);
  const chatItems = chats.data?.items ?? [];
  return (
    <div className={css({ '& > :not(:last-child)': { marginBlockEnd: '6' } })}>
      <ListPageHeader title={t('layout.nav.prompts')} />
      {chats.isError ? (
        <Alert
          tone="error"
          action={
            <Button size="sm" variant="ghost" color="secondary" onClick={() => void chats.refetch()}>
              {t('common.retry')}
            </Button>
          }
        >
          {errorMessage(chats.error)}
        </Alert>
      ) : null}

      {/* Master and detail split by one hairline (above the detail when stacked, beside it when wide), as on the Providers page. */}
      <div
        className={css({
          display: 'grid',
          gap: '6',
          alignItems: 'start',
          // 332px = the rail's 308px plus its 24px gutter to the hairline.
          '@media (min-width: 1200px)': { gridTemplateColumns: '332px minmax(0, 1fr)', columnGap: '0' },
        })}
      >
        <aside
          className={css({
            minWidth: '0',
            alignSelf: 'start',
            '@media (min-width: 1200px)': {
              paddingInlineEnd: '6',
              position: 'sticky',
              // The same air under the header and above the window edge; past that the rail's list scrolls on its own.
              top: 'calc(var(--app-header-offset) + token(spacing.6))',
              maxHeight: 'calc(100dvh - var(--app-header-offset) - token(spacing.6) * 2)',
              display: 'flex',
              flexDirection: 'column',
            },
          })}
        >
          <PromptScopeRail
            chats={chatItems}
            selectedChat={chat ?? null}
            search={query.value.search}
            onSearch={(next) => query.apply({ chat: query.value.chat, search: next })}
            // The filter stays, so the next list is already narrowed.
            onSelect={(chatId) => query.apply({ chat: chatId ?? '', search: query.value.search })}
            onRefresh={() => void chats.refetch()}
            refreshing={chats.isRefetching}
            loading={chats.isPending}
          />
        </aside>

        <PromptDetail
          key={chat ?? 'global'}
          chat={chat}
          chatTitle={chatItems.find((item) => item.id === chat)?.title ?? null}
        />
      </div>
    </div>
  );
}
