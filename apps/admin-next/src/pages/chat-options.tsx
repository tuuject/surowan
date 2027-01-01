import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Skeleton } from '@tuuject/koi-react/skeleton';
import { css } from '@tuuject/koi-react/styled-system/css';
import { type ReactElement, useId, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { DetailError, FormActionBar, ListPageHeader, MonoValue } from '@/components/business';
import { BasicSection } from '@/components/chats/chat-options-basic-section';
import { DecisionGateSection } from '@/components/chats/chat-options-decision-gate-section';
import {
  type BasicDraft,
  baselineSource,
  type ChatOptionsBaseline,
  type ChatOptionsEdits,
  type ChatOptionsSectionId,
  type ChatOptionsSource,
  type ChatPatch,
  chatOptionsSource,
  type DecisionGateDraft,
  emptyEdits,
  freshBasicDraft,
  freshDecisionGateDraft,
  freshGroupMemoryDraft,
  freshMcpDraft,
  freshParticipationDraft,
  freshProactiveDraft,
  freshSectionDraft,
  type GroupMemoryDraft,
  hasEdits,
  isSectionUnchanged,
  type McpDraft,
  type ParticipationDraft,
  type ProactiveDraft,
} from '@/components/chats/chat-options-draft.ts';
import { GroupMemorySection } from '@/components/chats/chat-options-group-memory-section';
import { McpSection } from '@/components/chats/chat-options-mcp-section';
import { parseChatOptions } from '@/components/chats/chat-options-parse.ts';
import { ParticipationSection } from '@/components/chats/chat-options-participation-section';
import { ProactiveSection } from '@/components/chats/chat-options-proactive-section';
import { chatOptionsSections, chatOptionsTitleKey, isGroupChat } from '@/components/chats/facts';
import { ModelSwitchConfirmDialog } from '@/components/models/model-switch-confirm-dialog';
import { ButtonLink } from '@/components/router-links';
import { SectionedPage, SectionMarks } from '@/components/sectioned-page';
import { useLeaveHold } from '@/hooks/use-leave-hold';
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

interface SectionDrafts {
  readonly basic: BasicDraft;
  readonly participation: ParticipationDraft;
  readonly proactive: ProactiveDraft;
  readonly decisionGate: DecisionGateDraft | null;
  readonly groupMemory: GroupMemoryDraft;
  readonly mcp: McpDraft | null;
}

/** The non-null draft of one section, for the generic edit helper. */
type SectionDraftMap = { [K in ChatOptionsSectionId]: NonNullable<SectionDrafts[K]> };

interface SaveVars {
  readonly patch: ChatPatch;
  readonly revision: string;
  readonly abort?: boolean;
}

/** `host` is empty for Telegram, so the list link stays exactly as it was. */
function listSearch(host: ChatHost): Record<string, string> {
  return host === 'telegram' ? {} : { host };
}

export function ChatOptionsPage({ host, chatId }: { readonly host: ChatHost; readonly chatId: string }): ReactElement {
  const { t } = useTranslation();
  const query = useQuery(chatsQuery(host));
  // The global entry gate and the MCP server list are independent queries: a
  // failure in one must not block the other sections from saving.
  const gate = useQuery({ ...decisionGateQuery, enabled: host === 'telegram' });
  const servers = useQuery(mcpServersQuery);

  // A background refetch failure keeps the last snapshot: only a first load
  // with no data at all is a hard error.
  const view = query.data;
  if (view === undefined) {
    if (query.isPending) {
      return <Skeleton className={css({ height: '480px', width: '100%', borderRadius: 'xl' })} />;
    }
    return (
      <DetailError
        error={query.error}
        notFoundTitle={t('pages.chats.options.loadFailed')}
        failedTitle={t('pages.chats.options.loadFailed')}
        backTo="/chats"
        backSearch={listSearch(host)}
        backLabel={t('pages.chats.options.backToList')}
      />
    );
  }
  // A Chat already removed from the file only waits for the restart, and the
  // list row has no edit entry either: it is not here.
  const chat = view.items.find((item) => item.id === chatId);
  if (chat === undefined || chat.saved === null) {
    return (
      <DetailError
        error={new ApiError(404, 'chat_not_found', t('pages.chats.options.notFound'))}
        notFoundTitle={t('pages.chats.options.notFound')}
        failedTitle={t('pages.chats.options.notFound')}
        backTo="/chats"
        backSearch={listSearch(host)}
        backLabel={t('pages.chats.options.backToList')}
      />
    );
  }
  const reload = async (): Promise<boolean> => {
    const result = await query.refetch();
    return result.error === null;
  };
  return (
    <ChatOptionsForm
      key={`${host}:${chatId}`}
      host={host}
      chat={chat}
      view={view}
      gate={gate.data}
      gatePending={gate.isPending}
      gateError={gate.error}
      servers={servers.data}
      serversPending={servers.isPending}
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
  gatePending,
  gateError,
  servers,
  serversPending,
  serversError,
  reload,
}: {
  readonly host: ChatHost;
  readonly chat: ChatEntry;
  readonly view: ChatsView;
  readonly gate: { readonly saved: DecisionGateValues } | undefined;
  readonly gatePending: boolean;
  readonly gateError: unknown;
  readonly servers: { readonly servers: readonly McpServerView[] } | undefined;
  readonly serversPending: boolean;
  readonly serversError: unknown;
  readonly reload: () => Promise<boolean>;
}): ReactElement {
  const { t } = useTranslation();
  const formId = useId();
  const write = useProviderWrite();
  const leave = useLeaveHold();
  const queryClient = useQueryClient();
  const live: ChatOptionsSource = { chat, view, servers, globalGate: gate?.saved };
  const [state, setState] = useState<{
    readonly edits: ChatOptionsEdits;
    readonly baseline: ChatOptionsBaseline | undefined;
  }>(() => ({ edits: emptyEdits(), baseline: undefined }));
  const [recovery, setRecovery] = useState(false);
  const [recoveryFailed, setRecoveryFailed] = useState(false);
  const [reloading, setReloading] = useState(false);
  const [inUse, setInUse] = useState<{ readonly count: number; readonly vars: SaveVars } | null>(null);
  // One reload at a time: an automatic read-back and a manual Reload share the
  // same promise, so a cancelled duplicate can never clear the draft early.
  const reloadPromise = useRef<Promise<boolean> | null>(null);
  // `isPending` only changes at the next render, so the second click of a double
  // click would still pass it and send the same revision again.
  const writing = useRef(false);
  const { edits, baseline } = state;
  // Display, validation and the diff all read this one source.
  const source = chatOptionsSource(baseline, live, edits);
  const parsed = parseChatOptions({ host, source, edits });

  const fresh: SectionDrafts = {
    basic: freshBasicDraft(source.chat),
    participation: freshParticipationDraft(source),
    proactive: freshProactiveDraft(source),
    decisionGate: freshDecisionGateDraft(source),
    groupMemory: freshGroupMemoryDraft(source.chat.saved?.group_memory ?? null),
    mcp: freshMcpDraft(source),
  };
  const draft: SectionDrafts = {
    basic: edits.basic ?? fresh.basic,
    participation: edits.participation ?? fresh.participation,
    proactive: edits.proactive ?? fresh.proactive,
    decisionGate: edits.decisionGate ?? fresh.decisionGate,
    groupMemory: edits.groupMemory ?? fresh.groupMemory,
    mcp: edits.mcp ?? fresh.mcp,
  };

  /**
   * Records one section's patch against the latest overlay. The baseline is
   * pinned at the first edit; the gate and the server list are pinned when their
   * own section is first edited, so a query that resolves later is used.
   */
  const applyEdit = <K extends ChatOptionsSectionId>(section: K, patch: Partial<SectionDraftMap[K]>): void => {
    setState((previous) => {
      const base: ChatOptionsBaseline = previous.baseline ?? {
        revision: view.revision,
        view,
        chat,
        gate: source.globalGate,
        servers,
      };
      // Pin the gate / server list only at the section's first edit; a later
      // edit keeps the pinned data even if the live query moved.
      let pinned = base;
      if (previous.edits[section] === undefined) {
        if (section === 'decisionGate') {
          pinned = { ...base, gate: live.globalGate };
        } else if (section === 'mcp') {
          pinned = { ...base, servers: live.servers };
        }
      }
      const freshValue = freshSectionDraft(section, baselineSource(pinned)) as SectionDraftMap[K] | null;
      if (freshValue === null) {
        return previous;
      }
      const current = (previous.edits[section] ?? freshValue) as SectionDraftMap[K];
      const next = { ...current, ...patch } as SectionDraftMap[K];
      const unchanged = isSectionUnchanged(section, next, freshValue);
      // A computed key cannot be narrowed to the mapped type; the call sites
      // pass the section's own draft, so one assertion is enough.
      const nextEdits = { ...previous.edits, [section]: unchanged ? undefined : next } as ChatOptionsEdits;
      return { edits: nextEdits, baseline: hasEdits(nextEdits) ? pinned : undefined };
    });
  };

  const reloadOnce = (): Promise<boolean> => {
    if (reloadPromise.current === null) {
      setReloading(true);
      reloadPromise.current = (async () => {
        try {
          return await reload();
        } finally {
          reloadPromise.current = null;
          setReloading(false);
        }
      })();
    }
    return reloadPromise.current;
  };

  const recover = async (): Promise<void> => {
    setRecovery(true);
    setRecoveryFailed(false);
    if (await reloadOnce()) {
      setState({ edits: emptyEdits(), baseline: undefined });
      setRecovery(false);
    } else {
      setRecoveryFailed(true);
    }
  };

  const save = useMutation({
    mutationFn: (vars: SaveVars) =>
      patchChat(
        host,
        chat.id,
        vars.abort === true ? { ...vars.patch, abort_running: true } : vars.patch,
        vars.revision,
      ),
    onSuccess: async (result) => {
      leave.goOn();
      // Put the written view straight into the cache (after cancelling an
      // in-flight read) and drop every overlay: the page follows the snapshot.
      await queryClient.cancelQueries({ queryKey: chatsQuery(host).queryKey });
      queryClient.setQueryData(chatsQuery(host).queryKey, result);
      setState({ edits: emptyEdits(), baseline: undefined });
      setInUse(null);
      setRecovery(false);
      setRecoveryFailed(false);
      const aborted = result.aborted_invocations ?? 0;
      write.succeeded(
        result.apply,
        aborted > 0 ? t('models.models.switchConfirm.stopped', { count: aborted }) : undefined,
      );
    },
    onError: (error, vars) => {
      write.failed(error);
      const running = modelInUseCount(error);
      if (running !== null) {
        setInUse({ count: running, vars });
        return;
      }
      // Any other failure closes the model-switch confirm so the action bar's
      // error is visible.
      setInUse(null);
      if (
        error instanceof ApiError &&
        (error.payload as { readonly file_written?: unknown } | null)?.file_written === true
      ) {
        void recover();
      }
    },
    onSettled: () => {
      writing.current = false;
    },
  });

  const send = (vars: SaveVars): void => {
    if (writing.current || save.isPending || recovery || reloading || parsed.changeCount === 0 || parsed.invalid) {
      return;
    }
    writing.current = true;
    save.mutate(vars);
  };

  const conflict = save.isError && !recovery && isConfigConflict(save.error);
  const handleDiscard = (): void => {
    if (save.isPending || reloading) {
      return;
    }
    if (!conflict && !recovery) {
      save.reset();
      setState({ edits: emptyEdits(), baseline: undefined });
      return;
    }
    void (async () => {
      if (!(await reloadOnce())) {
        setRecovery(true);
        setRecoveryFailed(true);
        return;
      }
      save.reset();
      setState({ edits: emptyEdits(), baseline: undefined });
      setRecovery(false);
      setRecoveryFailed(false);
    })();
  };

  const actionError = (): string | null => {
    if (recovery) {
      return recoveryFailed ? t('pages.chats.options.reloadFailed') : t('pages.chats.options.recoveryNeeded');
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
  const title = t(`pages.chats.options.title.${chatOptionsTitleKey(chat)}`);
  const visible = new Set(chatOptionsSections(chat));
  const errorOf = (section: ChatOptionsSectionId): string | undefined => {
    const key = parsed.errors[section];
    return key === undefined ? undefined : t(`pages.chats.${key}`);
  };
  const disabled = save.isPending || recovery || reloading;
  const topicInvalid = parsed.errors.basic === 'invalidTopicIds';
  // A failed save keeps its message until it is dismissed, even with no draft left.
  const nothingToDiscard = !hasEdits(edits) && !recovery && !save.isError;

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
            <ButtonLink to="/chats" search={listSearch(host)} variant="outline" color="secondary">
              {t('pages.chats.options.backToList')}
            </ButtonLink>
          }
        />
        <SectionedPage
          renderNavEnd={(id) => {
            const section = parsed.sections[id as ChatOptionsSectionId];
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
              // During a recovery the edits are already in the file; only the read-back is missing.
              unsaved={(parsed.changeCount > 0 || parsed.invalid) && !recovery}
              leave={leave}
              form={formId}
              status={status}
              statusId="chat-options-status"
              error={actionError()}
              submitLabel={t('pages.chats.options.save')}
              submittingLabel={t('common.saving')}
              submitting={save.isPending}
              submitDisabled={parsed.changeCount === 0 || parsed.invalid || disabled}
              discardLabel={recovery || conflict ? t('common.reload') : t('pages.chats.options.discard')}
              discardDisabled={save.isPending || reloading || nothingToDiscard}
              onDiscard={handleDiscard}
            />
          }
        >
          <form
            id={formId}
            noValidate
            onSubmit={(event) => {
              event.preventDefault();
              send({ patch: parsed.changes, revision: baseline?.revision ?? view.revision });
            }}
          >
            <fieldset
              disabled={disabled}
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
                id={source.chat.id}
                group={isGroupChat(source.chat)}
                view={source.view}
                draft={draft.basic}
                topicError={topicInvalid ? errorOf('basic') : undefined}
                error={topicInvalid ? undefined : errorOf('basic')}
                disabled={disabled}
                onChange={(patch) => applyEdit('basic', patch)}
              />
              {visible.has('participation') ? (
                <ParticipationSection
                  host={host}
                  view={source.view}
                  chat={source.chat}
                  draft={draft.participation}
                  error={errorOf('participation')}
                  disabled={disabled}
                  onChange={(patch) => applyEdit('participation', patch)}
                />
              ) : null}
              {visible.has('proactive') ? (
                <ProactiveSection
                  view={source.view}
                  draft={draft.proactive}
                  error={errorOf('proactive')}
                  disabled={disabled}
                  onChange={(patch) => applyEdit('proactive', patch)}
                />
              ) : null}
              {visible.has('decisionGate') ? (
                <DecisionGateSection
                  draft={draft.decisionGate}
                  global={source.globalGate}
                  loading={gatePending && source.globalGate === undefined}
                  globalError={source.globalGate === undefined ? gateError : undefined}
                  error={errorOf('decisionGate')}
                  disabled={disabled}
                  onChange={(next) => applyEdit('decisionGate', next)}
                />
              ) : null}
              {visible.has('groupMemory') ? (
                <GroupMemorySection
                  draft={draft.groupMemory}
                  error={errorOf('groupMemory')}
                  disabled={disabled}
                  onChange={(patch) => applyEdit('groupMemory', patch)}
                />
              ) : null}
              <McpSection
                servers={source.servers?.servers}
                loading={serversPending && source.servers === undefined}
                serversError={source.servers === undefined ? serversError : undefined}
                draft={draft.mcp}
                error={errorOf('mcp')}
                disabled={disabled}
                onChange={(patch) => applyEdit('mcp', patch)}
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
            send({ ...inUse.vars, abort: true });
          }
        }}
        onCancel={() => setInUse(null)}
      />
    </>
  );
}
