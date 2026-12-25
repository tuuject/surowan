import { useMutation, useQuery } from '@tanstack/react-query';
import { Alert } from '@tuuject/koi-react/alert';
import { Button } from '@tuuject/koi-react/button';
import { Skeleton } from '@tuuject/koi-react/skeleton';
import { css } from '@tuuject/koi-react/styled-system/css';
import { type ReactElement, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { ConfirmDialog, HostTabs, ListFooter, ListPageHeader, useClientPagination } from '@/components/business';
import { ChatCardList } from '@/components/chats/card-list';
import { ChatDialog } from '@/components/chats/chat-dialog';
import { ChatTable } from '@/components/chats/chat-table';
import type { ChatRowHandlers } from '@/components/chats/row-parts';
import { ChatsToolbar } from '@/components/chats/toolbar';
import { RestartBanner } from '@/components/models/restart-banner';
import type { ChatEntry, ChatsView } from '@/lib/api/chats.ts';
import { deleteChat } from '@/lib/api/chats.ts';
import { restartServer } from '@/lib/api/config.ts';
import { errorMessage } from '@/lib/errors';
import type { ChatHost } from '@/lib/host.ts';
import { useListQuery } from '@/lib/list-query';
import { isConfigConflict } from '@/lib/model-manager';
import { chatsQuery, decisionGateQuery } from '@/lib/queries';
import { waitForAdminServer } from '@/lib/restart';
import { toast } from '@/lib/toast.ts';
import { useDiscordInUse } from '@/lib/use-hosts.ts';
import { useProviderWrite } from '@/lib/use-provider-write';

/** `host` is empty for Telegram, so the links that existed before a second host keep working. */
const EMPTY_FILTERS = { search: '', host: '' };

/**
 * The table needs this much width for its five columns to read without
 * squeezing; below it, measured on the list's own box rather than the window,
 * the same Chats render as a stacked list.
 */
const tableShown = css({ display: 'none', '@container (min-width: 920px)': { display: 'block' } });
const listShown = css({ '@container (min-width: 920px)': { display: 'none' } });

export default function ChatsPage(): ReactElement {
  const { t } = useTranslation();
  const listQuery = useListQuery(EMPTY_FILTERS);
  const search = listQuery.value.search;
  // One host's chats at a time: their ids, settings and writes are that host's own.
  const host: ChatHost = listQuery.value.host === 'discord' ? 'discord' : 'telegram';
  const discordInUse = useDiscordInUse();
  const query = useQuery(chatsQuery(host));
  // The Chats view leaves out the global entry gate; without it a row names only its own overrides.
  // A Discord channel has no entry gate.
  const gate = useQuery({ ...decisionGateQuery, enabled: host === 'telegram' });
  const write = useProviderWrite();
  // The add dialog stays mounted so it can play the exit transition; `nonce` remounts the form.
  const [adding, setAdding] = useState<{ readonly view: ChatsView; readonly nonce: number } | null>(null);
  const [addOpen, setAddOpen] = useState(false);
  const [removing, setRemoving] = useState<{ readonly chat: ChatEntry; readonly revision: string } | null>(null);
  const [removeOpen, setRemoveOpen] = useState(false);
  const remove = useMutation({
    mutationFn: (target: { readonly chat: ChatEntry; readonly revision: string }) =>
      deleteChat(target.chat.host_kind, target.chat.id, target.revision),
    onSuccess: (result) => {
      // Only the visibility flips: the snapshot keeps feeding the title during the exit fade.
      setRemoveOpen(false);
      write.succeeded(result.apply);
    },
    onError: (error) => {
      write.failed(error);
      if (isConfigConflict(error)) {
        setRemoveOpen(false);
        toast.error('config.jsonc changed. Nothing was removed - review the refreshed Chat before trying again.');
      }
    },
  });
  const restart = useMutation({
    mutationFn: restartServer,
    onSuccess: async () => {
      toast.info(t('pages.chats.restarting'));
      const recovered = await waitForAdminServer();
      write.refresh();
      if (recovered) {
        toast.success(t('pages.chats.serverBack'));
      } else {
        toast.error(t('pages.chats.restartTimeout'));
      }
    },
    onError: (error) => toast.error(errorMessage(error)),
  });
  const filteredChats = (query.data?.items ?? []).filter((chatEntry) => {
    if (search.length === 0) {
      return true;
    }
    const needle = search.toLowerCase();
    return chatEntry.id.includes(needle) || (chatEntry.title ?? '').toLowerCase().includes(needle);
  });
  const pagination = useClientPagination(filteredChats, listQuery.resetKey);
  // The header and the platform switch belong to the page, not to one platform's answer: a list that is
  // loading or failed still leaves the way to the other platform open.
  const hostTabs =
    discordInUse || host === 'discord' ? (
      <HostTabs
        label={t('pages.chats.hostSwitch')}
        value={host}
        onChange={(next) => listQuery.apply({ search: '', host: next === 'telegram' ? '' : next })}
      />
    ) : null;
  if (query.isPending) {
    return (
      <div className={css({ '& > :not(:last-child)': { marginBlockEnd: '5' } })}>
        <ListPageHeader title={t('pages.chats.allowlistTitle')} />
        {hostTabs}
        <Skeleton className={css({ height: '256px', width: '100%', borderRadius: 'xl' })} />
      </div>
    );
  }
  if (query.isError) {
    return (
      <div className={css({ '& > :not(:last-child)': { marginBlockEnd: '3' } })}>
        <ListPageHeader title={t('pages.chats.allowlistTitle')} />
        {hostTabs}
        <Alert
          tone="error"
          action={
            <Button size="sm" variant="ghost" color="secondary" onClick={() => void query.refetch()}>
              {t('common.retry')}
            </Button>
          }
        >
          {errorMessage(query.error)}
        </Alert>
      </div>
    );
  }
  const view = query.data;
  const handlers: ChatRowHandlers = {
    onRemove: (chat) => {
      remove.reset();
      setRemoving({ chat, revision: view.revision });
      setRemoveOpen(true);
    },
  };
  return (
    <div className={css({ '& > :not(:last-child)': { marginBlockEnd: '5' } })}>
      <ListPageHeader title={t('pages.chats.allowlistTitle')} />
      {hostTabs}
      <RestartBanner
        paths={view.restart_required}
        supervised={view.supervised}
        pending={restart.isPending}
        onRestart={() => restart.mutate()}
      />
      <ChatsToolbar
        search={search}
        onSearch={(next) => listQuery.apply({ search: next, host: listQuery.value.host })}
        onAdd={() => {
          setAdding((previous) => ({ view, nonce: (previous?.nonce ?? 0) + 1 }));
          setAddOpen(true);
        }}
        onRefresh={() => {
          void query.refetch();
          void gate.refetch();
        }}
        refreshing={query.isRefetching}
      />
      <div className={css({ containerType: 'inline-size' })}>
        <div className={tableShown}>
          <ChatTable view={view} items={pagination.items} gate={gate.data} handlers={handlers} />
          <ListFooter
            count={pagination.total}
            page={pagination.page}
            pageCount={pagination.pageCount}
            onPageChange={pagination.onPageChange}
          />
        </div>
        <div className={listShown}>
          <ChatCardList view={view} items={pagination.items} gate={gate.data} handlers={handlers} />
          <ListFooter
            inset={false}
            count={pagination.total}
            page={pagination.page}
            pageCount={pagination.pageCount}
            onPageChange={pagination.onPageChange}
          />
        </div>
      </div>
      <ChatDialog open={addOpen} onOpenChange={setAddOpen} view={adding?.view ?? view} formKey={adding?.nonce ?? 0} />
      {/* `open` stays apart from the snapshot so the Chat id doesn't blank out while the exit fade plays. */}
      <ConfirmDialog
        open={removeOpen}
        onOpenChange={(open) => {
          if (!open && !remove.isPending) {
            setRemoveOpen(false);
          }
        }}
        title={t('pages.chats.removeTitle', { id: removing?.chat.id ?? '' })}
        description={t('pages.chats.removeDescription')}
        confirmText={t('pages.chats.removeConfirm')}
        destructive
        pending={remove.isPending}
        error={remove.isError ? errorMessage(remove.error) : null}
        onConfirm={() => {
          if (removing !== null) {
            remove.mutate(removing);
          }
        }}
      />
    </div>
  );
}
