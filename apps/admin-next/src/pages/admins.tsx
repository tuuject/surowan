import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Alert } from '@tuuject/koi-react/alert';
import { Button } from '@tuuject/koi-react/button';
import { Dialog } from '@tuuject/koi-react/dialog';
import { Field } from '@tuuject/koi-react/field';
import { PlusIcon } from '@tuuject/koi-react/icons';
import { Input } from '@tuuject/koi-react/input';
import { css } from '@tuuject/koi-react/styled-system/css';
import { type ReactElement, useState } from 'react';
import { useTranslation } from 'react-i18next';
import {
  type ColumnSpec,
  ConfirmDialog,
  HostTabs,
  ListFooter,
  ListPageHeader,
  ListSearchForm,
  ListToolbar,
  MonoValue,
  QueryTextField,
  RowActions,
  TableShell,
  useClientPagination,
} from '@/components/business';
import { addBotAdmin, removeBotAdmin } from '@/lib/api/admin.ts';
import { errorMessage } from '@/lib/errors';
import { type ChatHost, snowflakeValid } from '@/lib/host.ts';
import { useListQuery } from '@/lib/list-query';
import { ADMINS_KEY, adminsQuery } from '@/lib/queries';
import { toast } from '@/lib/toast.ts';
import { useDiscordInUse } from '@/lib/use-hosts.ts';

/** `host` is empty for Telegram, so the links that existed before a second host keep working. */
const EMPTY_FILTERS = { search: '', host: '' };
const EMPTY_SEARCH = { search: '' };

/** A Telegram user ID is a positive safe integer; a Discord one is a Snowflake, checked as a string. */
const USER_ID_VALID: Record<ChatHost, (value: string) => boolean> = {
  telegram: (value) => /^\d{1,15}$/.test(value) && Number(value) > 0,
  discord: snowflakeValid,
};

/** The field the ID is named by on each host; the product names stay as they are. */
const USER_ID_LABEL_KEY = {
  telegram: 'common.telegramUserId',
  discord: 'common.discordUserId',
} as const satisfies Record<ChatHost, string>;

export default function AdminsPage(): ReactElement {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const query = useListQuery(EMPTY_FILTERS);
  const search = query.value.search;
  // One host's whitelist at a time: each is its own config field with its own kind of ID.
  const host: ChatHost = query.value.host === 'discord' ? 'discord' : 'telegram';
  const discordInUse = useDiscordInUse();
  const userIdLabel = t(USER_ID_LABEL_KEY[host]);
  const [addOpen, setAddOpen] = useState(false);
  const [userIdDraft, setUserIdDraft] = useState('');
  const [userIdError, setUserIdError] = useState<string | null>(null);
  const [removing, setRemoving] = useState<{ readonly host: ChatHost; readonly id: string } | null>(null);
  const [removeOpen, setRemoveOpen] = useState(false);

  const admins = useQuery(adminsQuery(host));

  const add = useMutation({
    mutationFn: (userId: string) => addBotAdmin(host, userId, admins.data?.revision ?? ''),
    onSuccess: (view) => {
      setAddOpen(false);
      toast.success(t('pages.admins.adminAdded'));
      // The response carries the fresh list and revision; skip a refetch.
      queryClient.setQueryData(adminsQuery(host).queryKey, view);
    },
    onError: () => {
      // Dialog stays open; the inline error shows why and the input is kept.
      void queryClient.invalidateQueries({ queryKey: ADMINS_KEY });
    },
  });

  const remove = useMutation({
    mutationFn: (target: { readonly host: ChatHost; readonly id: string }) =>
      removeBotAdmin(target.host, target.id, admins.data?.revision ?? ''),
    onSuccess: (view, target) => {
      setRemoveOpen(false);
      toast.success(t('pages.admins.adminRemoved'));
      queryClient.setQueryData(adminsQuery(target.host).queryKey, view);
    },
    onError: () => {
      // The list refreshes so a row removed elsewhere disappears.
      void queryClient.invalidateQueries({ queryKey: ADMINS_KEY });
    },
  });

  const columns: readonly ColumnSpec<string>[] = [
    {
      key: 'user_id',
      title: userIdLabel,
      render: (id) => <MonoValue value={id} />,
    },
    {
      key: 'actions',
      title: t('pages.admins.colActions'),
      align: 'right',
      width: 104,
      render: (id) => (
        <RowActions>
          <Button
            size="sm"
            variant="ghost"
            color="error"
            onClick={() => {
              remove.reset();
              setRemoving({ host, id });
              setRemoveOpen(true);
            }}
          >
            {t('pages.admins.remove')}
          </Button>
        </RowActions>
      ),
    },
  ];

  const filteredAdmins = (admins.data?.ids ?? []).filter((id) => (search.length === 0 ? true : id.includes(search)));
  const pagination = useClientPagination(filteredAdmins, query.resetKey);

  const submitAdd = (): void => {
    const trimmed = userIdDraft.trim();
    if (!USER_ID_VALID[host](trimmed)) {
      setUserIdError(t(`pages.admins.${host}.invalidUserId`));
      return;
    }
    setUserIdError(null);
    add.mutate(trimmed);
  };

  return (
    <div className={css({ '& > :not(:last-child)': { marginBlockEnd: '5' } })}>
      <ListPageHeader title={t('layout.nav.botAdmins')} />
      {discordInUse || host === 'discord' ? (
        <HostTabs
          label={t('pages.admins.hostSwitch')}
          value={host}
          onChange={(next) => query.apply({ search: '', host: next === 'telegram' ? '' : next })}
        />
      ) : null}
      {/* The host is the page's tab, not a filter: searching or resetting keeps it. */}
      <ListSearchForm
        value={{ search }}
        emptyValue={EMPTY_SEARCH}
        onSearch={(next) => query.apply({ ...next, host: query.value.host })}
      >
        {({ draft, change }) => (
          <QueryTextField label={userIdLabel} value={draft.search} onChange={(search) => change({ search })} />
        )}
      </ListSearchForm>

      <ListToolbar onRefresh={() => void admins.refetch()} refreshing={admins.isRefetching}>
        <Button
          variant="outline"
          iconStart={<PlusIcon />}
          onClick={() => {
            add.reset();
            setUserIdDraft('');
            setUserIdError(null);
            setAddOpen(true);
          }}
        >
          {t('pages.admins.addAdmin')}
        </Button>
      </ListToolbar>

      {admins.isError ? <Alert tone="error">{errorMessage(admins.error)}</Alert> : null}
      {admins.isPending || admins.data !== undefined ? (
        <div>
          <TableShell
            columns={columns}
            data={pagination.items}
            rowKey={(id) => id}
            loading={admins.isPending}
            emptyText={search.length === 0 ? t('pages.admins.emptyAdmins') : t('layout.koi.noMatches')}
          />
          <ListFooter
            count={pagination.total}
            page={pagination.page}
            pageCount={pagination.pageCount}
            onPageChange={pagination.onPageChange}
          />
        </div>
      ) : null}

      <Dialog
        open={addOpen}
        onOpenChange={(open) => {
          if (!open && !add.isPending) {
            setAddOpen(false);
          }
        }}
        title={t('pages.admins.addTitle')}
        description={t(`pages.admins.${host}.addDescription`)}
        footer={
          <>
            <Button variant="ghost" color="secondary" disabled={add.isPending} onClick={() => setAddOpen(false)}>
              {t('common.cancel')}
            </Button>
            <Button type="submit" form="admin-add-form" loading={add.isPending} loadingLabel={t('pages.admins.adding')}>
              {t('pages.admins.add')}
            </Button>
          </>
        }
      >
        <form
          id="admin-add-form"
          noValidate
          className={css({ display: 'flex', flexDirection: 'column', gap: '4' })}
          onSubmit={(event) => {
            event.preventDefault();
            submitAdd();
          }}
        >
          <Field label={userIdLabel} error={userIdError ?? undefined}>
            <Input
              inputMode="numeric"
              placeholder={t(`pages.admins.${host}.userIdPlaceholder`)}
              value={userIdDraft}
              onChange={(event) => {
                setUserIdDraft(event.target.value);
                setUserIdError(null);
              }}
              dir="ltr"
            />
          </Field>
          {add.isError ? (
            <p role="alert" className={css({ margin: '0', color: 'error-text', overflowWrap: 'anywhere' })}>
              {errorMessage(add.error)}
            </p>
          ) : null}
        </form>
      </Dialog>

      <ConfirmDialog
        open={removeOpen}
        onOpenChange={(open) => {
          if (!open && !remove.isPending) {
            setRemoveOpen(false);
          }
        }}
        title={t('pages.admins.removeTitle', { id: removing?.id ?? '' })}
        description={t('pages.admins.removeDescription')}
        confirmText={t('pages.admins.removeConfirm')}
        cancelText={t('common.cancel')}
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
