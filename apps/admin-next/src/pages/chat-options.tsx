import { useMutation, useQuery } from '@tanstack/react-query';
import { Skeleton } from '@tuuject/koi-react/skeleton';
import { css } from '@tuuject/koi-react/styled-system/css';
import { type ReactElement, useId, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { DetailError, FormActionBar, ListPageHeader, MonoValue } from '@/components/business';
import { BasicSection } from '@/components/chats/chat-options-basic-section';
import { DecisionGateSection } from '@/components/chats/chat-options-decision-gate-section';
import {
  type ChatOptionsBaseline,
  type ChatOptionsDraft,
  type ChatOptionsSource,
  type ChatPatch,
  chatOptionsSnapshotUpdate,
  freshChatOptionsDraft,
} from '@/components/chats/chat-options-draft.ts';
import { GroupMemorySection } from '@/components/chats/chat-options-group-memory-section';
import { McpSection } from '@/components/chats/chat-options-mcp-section';
import { parseChatOptionsDraft } from '@/components/chats/chat-options-parse.ts';
import { ParticipationSection } from '@/components/chats/chat-options-participation-section';
import { ProactiveSection } from '@/components/chats/chat-options-proactive-section';
import { isGroupChat } from '@/components/chats/facts';
import { ModelSwitchConfirmDialog } from '@/components/models/model-switch-confirm-dialog';
import { ButtonLink } from '@/components/router-links';
import { SectionedPage, SectionMarks } from '@/components/sectioned-page';
import type { ChatEntry, ChatsView } from '@/lib/api/chats.ts';
import { patchChat } from '@/lib/api/chats.ts';
import { ApiError } from '@/lib/api/core.ts';
import type { DecisionGateValues } from '@/lib/api/decision-gate.ts';
import type { McpServerView } from '@/lib/api/mcp-servers.ts';
import { errorMessage } from '@/lib/errors';
import type { ChatHost } from '@/lib/host.ts';
import { isConfigConflict, modelInUseCount } from '@/lib/model-manager';
import { chatsQuery, decisionGateQuery, mcpServersQuery } from '@/lib/queries';
import { useProviderWrite } from '@/lib/use-provider-write';

/** The title the row's edit link and the page share: Group / Channel / Chat options. */
export function chatOptionsTitleKey(chat: ChatEntry): 'group' | 'channel' | 'chat' {
  if (chat.host_kind === 'discord') {
    return 'channel';
  }
  return isGroupChat(chat) ? 'group' : 'chat';
}

export function ChatOptionsPage({ host, chatId }: { readonly host: ChatHost; readonly chatId: string }): ReactElement {
  const { t } = useTranslation();
  const query = useQuery(chatsQuery(host));
  // The global entry gate and the MCP server list are independent queries: a
  // failure in one must not block the other sections from saving.
  const gate = useQuery({ ...decisionGateQuery, enabled: host === 'telegram' });
  const servers = useQuery(mcpServersQuery);

  if (query.isPending) {
    return <Skeleton className={css({ height: '480px', width: '100%', borderRadius: 'xl' })} />;
  }
  if (query.isError) {
    return (
      <DetailError
        error={query.error}
        notFoundTitle={t('pages.chats.options.loadFailed')}
        failedTitle={t('pages.chats.options.loadFailed')}
        backTo="/chats"
        backLabel={t('pages.chats.options.backToList')}
      />
    );
  }
  const view = query.data;
  const chat = view.items.find((item) => item.id === chatId);
  if (chat === undefined) {
    return (
      <DetailError
        error={new ApiError(404, 'chat_not_found', t('pages.chats.options.notFound'))}
        notFoundTitle={t('pages.chats.options.notFound')}
        failedTitle={t('pages.chats.options.notFound')}
        backTo="/chats"
        backLabel={t('pages.chats.options.backToList')}
      />
    );
  }
  const reload = async (): Promise<ChatsView | undefined> => (await query.refetch()).data;
  return (
    <ChatOptionsForm
      host={host}
      chat={chat}
      view={view}
      gate={gate.data}
      gateError={gate.error}
      servers={servers.data}
      serversError={servers.error}
      reload={reload}
    />
  );
}

function ChatOptionsForm({
  host,
  chat,
  view,
  gate,
  gateError,
  servers,
  serversError,
  reload,
}: {
  readonly host: ChatHost;
  readonly chat: ChatEntry;
  readonly view: ChatsView;
  readonly gate: { readonly saved: DecisionGateValues } | undefined;
  readonly gateError: unknown;
  readonly servers: { readonly servers: readonly McpServerView[] } | undefined;
  readonly serversError: unknown;
  readonly reload: () => Promise<ChatsView | undefined>;
}): ReactElement {
  const { t } = useTranslation();
  const formId = useId();
  const write = useProviderWrite();
  const source = (next: ChatsView, entry: ChatEntry): ChatOptionsSource => ({
    chat: entry,
    view: next,
    servers,
    globalGate: gate?.saved,
  });
  const [state, setState] = useState<{ readonly baseline: ChatOptionsBaseline; readonly draft: ChatOptionsDraft }>(
    () => {
      const fresh = freshChatOptionsDraft(source(view, chat));
      return { baseline: { revision: view.revision, draft: fresh }, draft: fresh };
    },
  );
  const [superseded, setSuperseded] = useState<string | null>(null);
  const [handledRevision, setHandledRevision] = useState<string | null>(null);
  const [recovery, setRecovery] = useState(false);
  const [reloadError, setReloadError] = useState<string | null>(null);
  const [inUse, setInUse] = useState<{ readonly count: number; readonly patch: ChatPatch } | null>(null);
  const { baseline, draft } = state;
  const parsed = parseChatOptionsDraft({
    host,
    view,
    chat,
    fresh: baseline.draft,
    draft,
    servers: servers?.servers,
  });

  // Our own save resets the page to the written snapshot; a still-rendered
  // pre-save view is ignored until a genuinely different revision arrives.
  if (handledRevision !== view.revision) {
    if (handledRevision !== null && superseded === view.revision) {
      // Ignore this stale snapshot.
    } else if (recovery && view.revision !== baseline.revision) {
      const fresh = freshChatOptionsDraft(source(view, chat));
      setHandledRevision(view.revision);
      setState({ baseline: { revision: view.revision, draft: fresh }, draft: fresh });
      setSuperseded(null);
      setRecovery(false);
      setReloadError(null);
    } else {
      const incoming: ChatOptionsBaseline = {
        revision: view.revision,
        draft: freshChatOptionsDraft(source(view, chat)),
      };
      const snapshot = chatOptionsSnapshotUpdate({
        incoming,
        baseline,
        superseded,
        clean: parsed.adoptable,
      });
      if (snapshot.superseded !== superseded) {
        setSuperseded(snapshot.superseded);
      }
      if (snapshot.adopt) {
        setHandledRevision(view.revision);
        setState({ baseline: incoming, draft: freshChatOptionsDraft(source(view, chat)) });
      }
    }
  }

  const save = useMutation({
    mutationFn: ({
      patch,
      revision,
      abort,
    }: {
      readonly patch: ChatPatch;
      readonly revision: string;
      readonly abort?: boolean;
    }) => patchChat(host, chat.id, abort === true ? { ...patch, abort_running: true } : patch, revision),
    onSuccess: (result) => {
      const entry = result.items.find((item) => item.id === chat.id) ?? chat;
      const fresh = freshChatOptionsDraft(source(result, entry));
      setHandledRevision(result.revision);
      setState({ baseline: { revision: result.revision, draft: fresh }, draft: fresh });
      setSuperseded(view.revision);
      setInUse(null);
      setRecovery(false);
      const aborted = result.aborted_invocations ?? 0;
      write.succeeded(
        result.apply,
        aborted > 0 ? t('models.models.switchConfirm.stopped', { count: aborted }) : undefined,
      );
    },
    onError: (error) => {
      write.failed(error);
      const running = modelInUseCount(error);
      if (running !== null) {
        setInUse({ count: running, patch: parsed.changes });
        return;
      }
      if (
        error instanceof ApiError &&
        (error.payload as { readonly file_written?: unknown } | null)?.file_written === true
      ) {
        // The file was written but not applied: re-read it before allowing another save.
        setRecovery(true);
        void reload().catch(() => undefined);
      }
    },
  });

  const send = (patch: ChatPatch, abort?: boolean): void => {
    if (save.isPending || recovery || parsed.changeCount === 0 || parsed.invalid) {
      return;
    }
    save.mutate({ patch, revision: baseline.revision, ...(abort === true ? { abort: true } : {}) });
  };

  const conflict = save.isError && !recovery && isConfigConflict(save.error);
  const handleDiscard = (): void => {
    if (save.isPending) {
      return;
    }
    if (!conflict && !recovery) {
      save.reset();
      const fresh = freshChatOptionsDraft(source(view, chat));
      setState({ baseline: { revision: view.revision, draft: fresh }, draft: fresh });
      setSuperseded(null);
      setReloadError(null);
      return;
    }
    setReloadError(null);
    void reload().then((next) => {
      if (next === undefined) {
        setReloadError(t('pages.chats.options.reloadFailed'));
        return;
      }
      const entry = next.items.find((item) => item.id === chat.id) ?? chat;
      const fresh = freshChatOptionsDraft(source(next, entry));
      save.reset();
      setState({ baseline: { revision: next.revision, draft: fresh }, draft: fresh });
      setHandledRevision(next.revision);
      setSuperseded(null);
      setRecovery(false);
    });
  };

  const actionError = (): string | null => {
    if (reloadError !== null) {
      return reloadError;
    }
    if (recovery) {
      return t('pages.chats.options.recoveryNeeded');
    }
    if (conflict) {
      return t('pages.chats.options.conflict');
    }
    return save.isError && modelInUseCount(save.error) === null ? errorMessage(save.error) : null;
  };
  const status = parsed.invalid
    ? t('pages.chats.options.invalid')
    : parsed.changeCount === 0
      ? t('pages.chats.options.unchanged')
      : t('pages.chats.options.pending', { count: parsed.changeCount });
  const titleKey = chatOptionsTitleKey(chat);
  const title = t(`pages.chats.options.title.${titleKey}`);

  return (
    <>
      <div className={css({ '& > :not(:last-child)': { marginBlockEnd: '5' } })}>
        <ListPageHeader
          title={title}
          description={
            <span className={css({ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: '2' })}>
              <span>{chat.title ?? t('pages.chats.unknownChat')}</span>
              <MonoValue value={chat.id} />
            </span>
          }
          actions={
            <ButtonLink
              to="/chats"
              search={{ host: host === 'telegram' ? '' : host }}
              variant="outline"
              color="secondary"
            >
              {t('pages.chats.options.backToList')}
            </ButtonLink>
          }
        />
        <SectionedPage
          renderNavEnd={(id) => {
            const section = parsed.sections[id as keyof typeof parsed.sections];
            return (
              <SectionMarks
                invalid={section?.invalid ?? false}
                changed={section?.changed ?? false}
                labels={{ invalid: t('sectionedPage.marks.invalid'), changed: t('sectionedPage.marks.changed') }}
              />
            );
          }}
          actionBar={
            <FormActionBar
              form={formId}
              status={status}
              statusId="chat-options-status"
              error={actionError()}
              submitLabel={t('pages.chats.options.save')}
              submittingLabel={t('common.saving')}
              submitting={save.isPending}
              submitDisabled={parsed.changeCount === 0 || parsed.invalid || save.isPending || recovery}
              discardLabel={recovery || conflict ? t('common.reload') : t('pages.chats.options.discard')}
              discardDisabled={save.isPending}
              onDiscard={handleDiscard}
            />
          }
        >
          <form
            id={formId}
            noValidate
            onSubmit={(event) => {
              event.preventDefault();
              send(parsed.changes);
            }}
          >
            <fieldset
              disabled={save.isPending || recovery}
              className={css({
                minInlineSize: '0',
                margin: '0',
                padding: '0',
                border: '0',
                '& > * + *': { marginBlockStart: '6' },
              })}
            >
              <BasicSection
                host={host}
                id={chat.id}
                view={view}
                draft={draft.basic}
                disabled={save.isPending || recovery}
                onChange={(patch) =>
                  setState((previous) => ({
                    ...previous,
                    draft: { ...previous.draft, basic: { ...previous.draft.basic, ...patch } },
                  }))
                }
              />
              <ParticipationSection
                host={host}
                view={view}
                chat={chat}
                draft={draft.participation}
                disabled={save.isPending || recovery}
                onChange={(patch) =>
                  setState((previous) => ({
                    ...previous,
                    draft: { ...previous.draft, participation: { ...previous.draft.participation, ...patch } },
                  }))
                }
              />
              {host === 'telegram' ? (
                <ProactiveSection
                  view={view}
                  draft={draft.proactive}
                  disabled={save.isPending || recovery}
                  onChange={(patch) =>
                    setState((previous) => ({
                      ...previous,
                      draft: { ...previous.draft, proactive: { ...previous.draft.proactive, ...patch } },
                    }))
                  }
                />
              ) : null}
              {host === 'telegram' ? (
                <DecisionGateSection
                  draft={draft.decisionGate}
                  global={gate?.saved}
                  globalError={gateError}
                  disabled={save.isPending || recovery}
                  onChange={(next) =>
                    setState((previous) => ({ ...previous, draft: { ...previous.draft, decisionGate: next } }))
                  }
                />
              ) : null}
              {isGroupChat(chat) ? (
                <GroupMemorySection
                  draft={draft.groupMemory}
                  disabled={save.isPending || recovery}
                  onChange={(patch) =>
                    setState((previous) => ({
                      ...previous,
                      draft: { ...previous.draft, groupMemory: { ...previous.draft.groupMemory, ...patch } },
                    }))
                  }
                />
              ) : null}
              <McpSection
                servers={servers?.servers}
                serversError={serversError}
                draft={draft.mcp}
                disabled={save.isPending || recovery}
                onChange={(patch) =>
                  setState((previous) => ({
                    ...previous,
                    draft: { ...previous.draft, mcp: { ...previous.draft.mcp, ...patch } },
                  }))
                }
              />
            </fieldset>
          </form>
        </SectionedPage>
      </div>
      <ModelSwitchConfirmDialog
        open={inUse !== null}
        count={inUse?.count ?? 0}
        pending={save.isPending}
        error={null}
        onConfirm={() => {
          if (inUse !== null) {
            send(inUse.patch, true);
          }
        }}
        onCancel={() => setInUse(null)}
      />
    </>
  );
}
