import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Alert } from '@tuuject/koi-react/alert';
import { Button, IconButton } from '@tuuject/koi-react/button';
import { SearchIcon } from '@tuuject/koi-react/icons';
import { Skeleton } from '@tuuject/koi-react/skeleton';
import { css } from '@tuuject/koi-react/styled-system/css';
import { type ReactElement, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import {
  ChatLabel,
  type ColumnSpec,
  ConfirmDialog,
  ListFooter,
  ListSearchForm,
  MonoValue,
  QuerySelectField,
  RowActions,
  TableShell,
  TextValue,
  TimeText,
  ToneBadge,
  useClientPagination,
} from '@/components/business';
import { UnsavedChangesGuard } from '@/components/business/unsaved-changes-guard';
import { RefreshIcon } from '@/components/icons';
import { Panel } from '@/components/layout/panel';
import { useLeaveHold } from '@/hooks/use-leave-hold';
import { ApiError } from '@/lib/api/core.ts';
import type { PromptSaveResponse, PromptScopeRef, PromptVersionItem } from '@/lib/api/prompts.ts';
import { cancelPromptRunning, failedPromptVersion, restorePromptVersion, savePrompt } from '@/lib/api/prompts.ts';
import { errorMessage } from '@/lib/errors';
import { chatQuery, listQuerySearch } from '@/lib/list-query';
import { promptDiffQuery, promptDocumentQuery, promptVersionsQuery } from '@/lib/queries';
import { toast } from '@/lib/toast.ts';
import { DiffView } from './diff-view';
import type { MarkdownInsertHandle } from './markdown-input';
import { type Notice, type PromptDraft, sourceLabelKey, sourceTone } from './prompt-draft';
import { PromptEditor } from './prompt-editor';
import { insertTemplateVariable, TemplateVariableMenu } from './template-variable-menu';

const PROMPT_CONFLICT_CODE = 'prompt_conflict';
const EMPTY_COMPARE = { from: '', to: '' };

/** The prompt an address names. The rail's filter sits in the same search and leaves the prompt alone. */
function promptOfSearch(search: Record<string, unknown>): string {
  const { chat = '' } = listQuerySearch(search);
  return chatQuery(chat.trim()) ?? '';
}

/** The editor reads every line break as a plain one, so a file with Windows ones must not count as edited. */
function sameText(left: string, right: string): boolean {
  const plain = (text: string): string => text.replace(/\r\n?/g, '\n');
  return plain(left) === plain(right);
}

/**
 * One prompt: its editor, its versions and every write to it. The page keys it
 * by scope, so a draft, a notice, an open confirmation or a write that answers
 * late never reaches the prompt selected next.
 */
export function PromptDetail({
  chat,
  chatTitle,
}: {
  /** The configured Chat ID, or undefined for the global prompt. */
  readonly chat: string | undefined;
  readonly chatTitle: string | null;
}): ReactElement {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const scope: PromptScopeRef = chat === undefined ? { scope: 'global' } : { scope: 'group', chat };
  const fileQuery = useQuery(promptDocumentQuery(scope));
  const versions = useQuery(promptVersionsQuery(scope));
  const leave = useLeaveHold();
  const [notice, setNotice] = useState<Notice | null>(null);
  // Each confirmation keeps `open` apart from its target, so closing never blanks the text mid-fade.
  const [cancelTarget, setCancelTarget] = useState<number | null>(null);
  const [cancelOpen, setCancelOpen] = useState(false);
  const [restoreTarget, setRestoreTarget] = useState<PromptVersionItem | null>(null);
  const [restoreOpen, setRestoreOpen] = useState(false);
  const [compare, setCompare] = useState<{ readonly from: string; readonly to: string } | null>(null);
  const [draft, setDraft] = useState<PromptDraft | null>(null);
  const file = fileQuery.data;
  if (draft !== null && file !== undefined && draft.hash !== file.content_hash) {
    // The draft belongs to the text it was typed over. Dropped for good: a later restore can bring that text back.
    setDraft(null);
  }
  const insertRef = useRef<MarkdownInsertHandle | null>(null);
  const applied = versions.data?.current ?? null;
  const items = versions.data?.items ?? [];
  const pagination = useClientPagination(items, '');
  const scopeTitle =
    chat === undefined ? (
      t('pages.prompts.globalScope')
    ) : (
      <ChatLabel
        chat={{ host_kind: 'telegram', title: chatTitle }}
        fallback={t('pages.prompts.chatScope', { id: chat })}
      />
    );

  const invalidatePrompts = (): void => {
    void queryClient.invalidateQueries({ queryKey: ['prompt-document'] });
    void queryClient.invalidateQueries({ queryKey: ['prompt-versions'] });
  };
  /** A conflict refetches the moved file; an apply failure still recorded a version. */
  const failWrite = (error: unknown): void => {
    if (error instanceof ApiError && error.code === PROMPT_CONFLICT_CODE) {
      setNotice({ kind: 'conflict' });
      void fileQuery.refetch();
      return;
    }
    if (failedPromptVersion(error) !== null) {
      setNotice({ kind: 'apply_failed', message: errorMessage(error) });
      invalidatePrompts();
      return;
    }
    setNotice({ kind: 'error', message: errorMessage(error) });
  };
  const succeedWrite = (result: PromptSaveResponse): void => {
    if (result.status === 'unchanged') {
      setNotice({ kind: 'unchanged' });
      return;
    }
    setNotice({ kind: 'saved' });
    toast.success(t('pages.prompts.savedToast'));
    invalidatePrompts();
    if (result.affected_running > 0) {
      setCancelTarget(result.affected_running);
      setCancelOpen(true);
    }
  };
  const save = useMutation({
    mutationFn: (draft: PromptDraft) => {
      const note = draft.note.trim();
      return savePrompt(scope, note.length === 0 ? { prompt: draft.text } : { prompt: draft.text, note }, draft.hash);
    },
    onMutate: () => {
      setNotice(null);
    },
    onSuccess: (result) => {
      succeedWrite(result);
      // With runs still on the old prompt the page stays and asks about them instead.
      if (result.status === 'unchanged' || result.affected_running === 0) {
        leave.goOn();
      }
    },
    onError: failWrite,
  });
  const restore = useMutation({
    mutationFn: (input: { readonly version: PromptVersionItem; readonly hash: string }) =>
      restorePromptVersion(
        input.version.id,
        { note: t('pages.prompts.restoreNote', { seq: input.version.seq }) },
        input.hash,
      ),
    onMutate: () => {
      setNotice(null);
    },
    onSuccess: (result) => {
      setRestoreOpen(false);
      setDraft(null);
      succeedWrite(result);
    },
    onError: (error) => {
      failWrite(error);
      // Both failures mean the recorded history moved: close the dialog onto
      // the refreshed file view and the failure notice.
      if (error instanceof ApiError && (error.code === PROMPT_CONFLICT_CODE || failedPromptVersion(error) !== null)) {
        setRestoreOpen(false);
      }
    },
  });
  const cancel = useMutation({
    mutationFn: () => cancelPromptRunning(scope),
    onSuccess: (result) => {
      setCancelOpen(false);
      toast.success(
        t('pages.prompts.cancelResult', { count: result.canceled_invocations, buckets: result.expired_buckets }),
      );
      void queryClient.invalidateQueries({ queryKey: ['prompt-versions'] });
    },
  });
  // A saved draft stays on screen until the refreshed file replaces it. Text typed before that would be lost with it,
  // so the editor is locked from the save until then.
  const saved = draft !== null && save.isSuccess && save.variables === draft;
  const saving = save.isPending || (saved && fileQuery.isFetching);
  // A note alone is never saved.
  const unsaved = file !== undefined && draft !== null && !saved && !sameText(draft.text, file.prompt);
  const diffSelection = compare ?? { from: '', to: '' };
  const diff = useQuery({ ...promptDiffQuery(diffSelection.from, diffSelection.to), enabled: compare !== null });
  const columns: readonly ColumnSpec<PromptVersionItem>[] = [
    {
      key: 'version',
      title: t('pages.prompts.colVersion'),
      // The "applied" badge is translated, so the pair wraps instead of pushing the version out of its cell.
      className: css({ whiteSpace: 'normal' }),
      width: 136,
      render: (row) => (
        <span className={css({ display: 'inline-flex', flexWrap: 'wrap', alignItems: 'center', gap: '2' })}>
          <MonoValue value={`v${row.seq}`} />
          {row.id === applied?.id ? <ToneBadge tone="success">{t('pages.prompts.currentBadge')}</ToneBadge> : null}
        </span>
      ),
    },
    {
      key: 'created',
      title: t('pages.prompts.colCreated'),
      width: 184,
      skeleton: '2026-01-18 10:58:15',
      render: (row) => <TimeText value={row.created_at} />,
    },
    {
      key: 'source',
      title: t('pages.prompts.colSource'),
      width: 112,
      render: (row) => <ToneBadge tone={sourceTone(row.source)}>{t(sourceLabelKey(row.source))}</ToneBadge>,
    },
    {
      key: 'note',
      title: t('pages.prompts.colNote'),
      render: (row) => <TextValue value={row.note} />,
    },
    {
      key: 'author',
      title: t('pages.prompts.colAuthor'),
      render: (row) => <TextValue value={row.created_by} />,
    },
    {
      key: 'actions',
      title: t('pages.prompts.colActions'),
      align: 'right',
      width: 104,
      render: (row) =>
        row.id === applied?.id ? null : (
          <RowActions>
            <Button
              size="sm"
              variant="ghost"
              color="secondary"
              disabled={file === undefined || restore.isPending}
              onClick={() => {
                restore.reset();
                setRestoreTarget(row);
                setRestoreOpen(true);
              }}
            >
              {t('pages.prompts.restore')}
            </Button>
          </RowActions>
        ),
    },
  ];
  return (
    <>
      <div
        className={css({
          display: 'flex',
          flexDirection: 'column',
          gap: '6',
          minWidth: '0',
          paddingBlockStart: '6',
          borderTopWidth: '1px',
          borderColor: 'divider',
          '@media (min-width: 1200px)': {
            // Stretch so the hairline runs the full height even when the rail is the taller column.
            alignSelf: 'stretch',
            paddingBlockStart: '0',
            paddingInlineStart: '6',
            borderTopWidth: '0',
            borderInlineStartWidth: '1px',
          },
        })}
      >
        <Panel
          variant="plain"
          title={scopeTitle}
          action={
            <TemplateVariableMenu
              disabled={fileQuery.isPending || fileQuery.isError || file === undefined || saving}
              onInsert={(insertion) => insertTemplateVariable(insertRef.current, insertion)}
            />
          }
        >
          {fileQuery.isPending ? (
            <Skeleton className={css({ height: '256px', width: '100%', borderRadius: 'xl' })} />
          ) : fileQuery.isError || file === undefined ? (
            <Alert
              tone="error"
              action={
                <Button size="sm" variant="ghost" color="secondary" onClick={() => void fileQuery.refetch()}>
                  {t('common.retry')}
                </Button>
              }
            >
              {errorMessage(fileQuery.error)}
            </Alert>
          ) : (
            <PromptEditor
              // A fresh editor for a moved file (save, restore, a hand edit): its undo history belongs to the old text.
              key={file.content_hash}
              file={file}
              applied={applied}
              draft={draft ?? { hash: file.content_hash, text: file.prompt, note: '' }}
              onChange={setDraft}
              notice={notice}
              saving={saving}
              onSave={(next) => save.mutate(next)}
              insertRef={insertRef}
            />
          )}
        </Panel>
        <Panel
          variant="plain"
          className={css({ borderTopWidth: '1px', borderColor: 'divider', paddingBlockStart: '6' })}
          title={t('pages.prompts.historyTitle')}
          action={
            <IconButton
              variant="ghost"
              color="secondary"
              label={t('layout.business.refreshList')}
              icon={<RefreshIcon />}
              disabled={versions.isRefetching}
              onClick={() => void versions.refetch()}
            />
          }
        >
          <div className={css({ display: 'flex', flexDirection: 'column', gap: '6' })}>
            <ListSearchForm
              value={compare ?? EMPTY_COMPARE}
              emptyValue={EMPTY_COMPARE}
              activeCount={compare === null ? 0 : 2}
              onSearch={(next) => {
                const valid =
                  next.from !== next.to &&
                  items.some((item) => item.id === next.from) &&
                  items.some((item) => item.id === next.to);
                setCompare(valid ? next : null);
              }}
              renderSubmitAndResetButton={() => (
                <Button type="submit" iconStart={<SearchIcon />}>
                  {t('pages.prompts.compare')}
                </Button>
              )}
            >
              {({ draft, change }) => (
                <>
                  <QuerySelectField
                    label={t('pages.prompts.compareFrom')}
                    value={draft.from}
                    onChange={(from) => change({ from })}
                    options={items.map((item) => ({ value: item.id, label: `v${item.seq}` }))}
                  />
                  <QuerySelectField
                    label={t('pages.prompts.compareTo')}
                    value={draft.to}
                    onChange={(to) => change({ to })}
                    options={items.map((item) => ({ value: item.id, label: `v${item.seq}` }))}
                  />
                </>
              )}
            </ListSearchForm>
            {versions.isError ? (
              <Alert
                tone="error"
                action={
                  <Button size="sm" variant="ghost" color="secondary" onClick={() => void versions.refetch()}>
                    {t('common.retry')}
                  </Button>
                }
              >
                {errorMessage(versions.error)}
              </Alert>
            ) : null}
            {versions.isPending || versions.data !== undefined ? (
              <div>
                <TableShell
                  columns={columns}
                  data={pagination.items}
                  rowKey={(row) => row.id}
                  loading={versions.isPending}
                  minWidth={880}
                  emptyText={t('pages.prompts.emptyVersions')}
                />
                <ListFooter
                  count={pagination.total}
                  page={pagination.page}
                  pageCount={pagination.pageCount}
                  onPageChange={pagination.onPageChange}
                />
              </div>
            ) : null}
            {compare === null ? null : diff.isPending ? (
              <Skeleton className={css({ height: '160px', width: '100%', borderRadius: 'xl' })} />
            ) : diff.isError || diff.data === undefined ? (
              <Alert tone="error">{errorMessage(diff.error)}</Alert>
            ) : diff.data.hunks.length === 0 ? (
              <p className={css({ textStyle: 'body', color: 'text-muted' })}>{t('pages.prompts.noDifferences')}</p>
            ) : (
              <DiffView diff={diff.data} />
            )}
          </div>
        </Panel>
      </div>
      <ConfirmDialog
        open={cancelOpen}
        onOpenChange={(open) => {
          if (!open && !cancel.isPending) {
            setCancelOpen(false);
          }
        }}
        title={t('pages.prompts.affectedTitle')}
        description={t('pages.prompts.affectedDescription', { count: cancelTarget ?? 0 })}
        confirmText={t('pages.prompts.affectedConfirm', { count: cancelTarget ?? 0 })}
        cancelText={t('pages.prompts.affectedDismiss')}
        destructive
        pending={cancel.isPending}
        error={cancel.isError ? errorMessage(cancel.error) : null}
        onConfirm={() => cancel.mutate()}
      />
      <ConfirmDialog
        open={restoreOpen}
        onOpenChange={(open) => {
          if (!open && !restore.isPending) {
            setRestoreOpen(false);
          }
        }}
        title={t('pages.prompts.restoreTitle', { seq: restoreTarget?.seq ?? '' })}
        description={
          unsaved ? (
            <>
              {t('pages.prompts.restoreDescription')}
              <br />
              {t('common.unsavedChanges.description')}
            </>
          ) : (
            t('pages.prompts.restoreDescription')
          )
        }
        confirmText={t('pages.prompts.restoreConfirm')}
        cancelText={t('common.cancel')}
        pending={restore.isPending}
        error={restore.isError ? errorMessage(restore.error) : null}
        onConfirm={() => {
          if (restoreTarget !== null && file !== undefined) {
            restore.mutate({ version: restoreTarget, hash: file.content_hash });
          }
        }}
      />
      <UnsavedChangesGuard
        when={unsaved}
        leave={leave}
        title={t('pages.prompts.leaveTitle')}
        subjectOf={promptOfSearch}
      />
    </>
  );
}
