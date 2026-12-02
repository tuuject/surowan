import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Alert } from '@tuuject/koi-react/alert';
import { Button } from '@tuuject/koi-react/button';
import { Drawer } from '@tuuject/koi-react/drawer';
import { Empty } from '@tuuject/koi-react/empty';
import { PlusIcon } from '@tuuject/koi-react/icons';
import { Spinner } from '@tuuject/koi-react/spinner';
import { css } from '@tuuject/koi-react/styled-system/css';
import { type ReactElement, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { ChatIcon } from '@/components/icons';
import { useMediaQuery } from '@/hooks/use-media-query';
import { ApiError } from '@/lib/api/core.ts';
import {
  type PlaygroundRoom,
  type PlaygroundTimelineItem,
  releasePlaygroundRoom,
  submitPlaygroundMessage,
} from '@/lib/api/playground.ts';
import { errorMessage } from '@/lib/errors';
import {
  playgroundInvocationsQuery,
  playgroundInvocationQuery,
  playgroundMessagesQuery,
  playgroundReleaseQuery,
  playgroundRoomQuery,
  playgroundRoomsQuery,
} from '@/lib/queries';
import { toast } from '@/lib/toast.ts';
import { Composer } from './composer.tsx';
import { AddMemberDialog, RoomSettingsDialog } from './dialogs.tsx';
import { Inspector } from './inspector.tsx';
import { RoomRail } from './room-rail.tsx';
import { type MessagePayload, mergeTimelinePages, messageExcerpt, outcomeUnknown, usePayloadKey } from './shared.tsx';
import { Timeline } from './timeline.tsx';
import { useAttachments } from './use-attachments.ts';
import { WorkspaceHeader } from './workspace-header.tsx';

const RUN_PAGE_SIZE = 50;

/** Text and reply target survive a room switch for the session; attachments and unresolved sends do not. */
const roomDrafts = new Map<string, { readonly text: string; readonly replySeq: string | null }>();

interface WorkspaceProps {
  readonly roomId: string;
  readonly runId: string | null;
  readonly onCreateRoom: () => void;
  readonly onSelectRoom: (roomId: string) => void;
  readonly onSelectRun: (originRoomId: string, runId: string | null) => void;
}

/**
 * The virtual-room workspace: one frame split by hairlines into the rail, the
 * chat log with its composer, and the run inspector. Every NEW message is held
 * by the room and only runs after the explicit Release in the top bar.
 */
export function PlaygroundWorkspace({
  roomId,
  runId,
  onCreateRoom,
  onSelectRoom,
  onSelectRun,
}: WorkspaceProps): ReactElement {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const isMedium = useMediaQuery('(min-width: 1024px)');
  const isWide = useMediaQuery('(min-width: 1280px)');

  const rooms = useQuery(playgroundRoomsQuery);
  const detail = useQuery(playgroundRoomQuery(roomId));
  const messagePages = useInfiniteQuery(playgroundMessagesQuery(roomId));
  const [runOffset, setRunOffset] = useState(0);
  const invocations = useQuery(playgroundInvocationsQuery(roomId, RUN_PAGE_SIZE, runOffset));

  const room: PlaygroundRoom | undefined = detail.data?.room;
  const participants = detail.data?.participants ?? [];
  const members = participants.filter((member) => !member.is_bot);
  const messages = useMemo(() => mergeTimelinePages(messagePages.data?.pages ?? []), [messagePages.data]);
  const bySeq = useMemo(() => new Map(messages.map((item) => [item.seq, item])), [messages]);
  const loadedSeqs = useMemo(() => new Set(messages.map((item) => item.seq)), [messages]);
  const status = messagePages.data?.pages[0]?.status;
  const pending = room?.pending ?? status?.pending ?? 0;
  const revision = room?.revision ?? status?.revision ?? '0';
  const latestInputSeq = room?.latest_input_seq ?? status?.latest_input_seq ?? '0';

  const [senderId, setSenderId] = useState('');
  const effectiveSender = members.some((member) => member.id === senderId) ? senderId : (members[0]?.id ?? '');
  const savedDraft = roomDrafts.get(roomId);
  const [draft, setDraft] = useState(savedDraft?.text ?? '');
  const [replySeq, setReplySeq] = useState<string | null>(savedDraft?.replySeq ?? null);
  const attachment = useAttachments(roomId);
  const [unresolved, setUnresolved] = useState<MessagePayload | null>(null);
  const [highlightSeq, setHighlightSeq] = useState<string | null>(null);
  const messageKey = usePayloadKey('message');
  const participantKey = usePayloadKey('participant');

  const [addMemberOpen, setAddMemberOpen] = useState(false);
  const [memberSession, setMemberSession] = useState(0);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [railOpen, setRailOpen] = useState(false);
  const [inspectorOpen, setInspectorOpen] = useState(runId !== null);

  const submit = useMutation({
    mutationFn: (payload: MessagePayload) =>
      submitPlaygroundMessage(roomId, { ...payload, request_key: messageKey.keyFor(payload) }),
    onSuccess: () => {
      messageKey.settle();
      setUnresolved(null);
      // The composer is locked while a send is in flight, so what is cleared
      // here is exactly what was sent.
      setDraft('');
      setReplySeq(null);
      roomDrafts.delete(roomId);
      attachment.clear();
      void queryClient.invalidateQueries({ queryKey: ['playground-messages', roomId] });
      void queryClient.invalidateQueries({ queryKey: ['playground-room', roomId] });
      void queryClient.invalidateQueries({ queryKey: ['playground-rooms'] });
    },
    onError: (error, payload) => {
      if (outcomeUnknown(error)) {
        setUnresolved(payload);
      } else {
        // The server refused before writing: the key is free and the draft
        // stays editable for the user to correct.
        messageKey.settle();
        setUnresolved(null);
      }
      toast.error(`${t('playground.composer.draftKept')}: ${errorMessage(error)}`);
    },
  });

  const release = useMutation({
    mutationFn: (input: { readonly revision: string; readonly throughSeq: string; readonly count: number }) =>
      releasePlaygroundRoom(roomId, {
        // One Release per room revision, so the revision is the payload.
        request_key: `release-${input.revision}`,
        revision: input.revision,
        through_seq: input.throughSeq,
      }),
    onSuccess: (result) => {
      if (result.invocation_id === null) {
        // This is the one release result the page cannot show in place.
        toast.success(t('playground.room.releasedEmpty'));
      }
      void queryClient.invalidateQueries({ queryKey: ['playground-room', roomId] });
      void queryClient.invalidateQueries({ queryKey: ['playground-messages', roomId] });
      void queryClient.invalidateQueries({ queryKey: ['playground-invocations', roomId] });
      void queryClient.invalidateQueries({ queryKey: ['playground-rooms'] });
    },
    onError: (error) => {
      if (error instanceof ApiError && error.code === 'release_conflict') {
        toast.error(t('playground.room.contributing'));
      } else {
        toast.error(errorMessage(error));
      }
      void queryClient.invalidateQueries({ queryKey: ['playground-room', roomId] });
      void queryClient.invalidateQueries({ queryKey: ['playground-messages', roomId] });
      void queryClient.invalidateQueries({ queryKey: ['playground-rooms'] });
    },
  });

  const shown: MessagePayload = unresolved ?? {
    sender_id: effectiveSender,
    text: draft,
    reply_to_seq: replySeq,
    asset_ids: attachment.attachments,
  };
  const replyTarget = shown.reply_to_seq === null ? undefined : bySeq.get(shown.reply_to_seq);
  const replyName =
    replyTarget === undefined
      ? null
      : (replyTarget.sender?.name ?? (replyTarget.sent_by_bot ? t('playground.members.bot') : '—'));
  const sendBlocked = shown.text.trim().length === 0 && shown.asset_ids.length === 0;
  const composerLocked = submit.isPending || unresolved !== null;
  const uploading = attachment.uploading;

  const send = (): void => {
    // `shown` is the unresolved payload while one waits, so this send replays
    // its request key instead of admitting a second message.
    if (!submit.isPending && !uploading && !sendBlocked && shown.sender_id.length > 0) {
      submit.mutate(shown);
    }
  };

  const runs = invocations.data?.items ?? [];
  const newestRunId = runs[0]?.id ?? null;
  const selectedRunId = runId ?? newestRunId;
  const selectedSummary = selectedRunId === null ? null : (runs.find((run) => run.id === selectedRunId) ?? null);
  const invocationQuery = useQuery(playgroundInvocationQuery(roomId, selectedRunId ?? ''));
  const invocation = invocationQuery.data?.invocation ?? selectedSummary;
  const sends = invocationQuery.data?.sends ?? [];
  const releaseDetailQuery = useQuery(playgroundReleaseQuery(roomId, invocation?.release_id ?? ''));
  const releaseDetail = releaseDetailQuery.data?.release ?? null;
  const pinned = runId !== null;

  const openRun = (id: string): void => {
    onSelectRun(roomId, id);
    if (!isWide) {
      setInspectorOpen(true);
    }
  };

  const viewMessageRun = (item: PlaygroundTimelineItem): void => {
    if (item.invocation_id !== null) {
      openRun(item.invocation_id);
      return;
    }
    const releaseId = item.release_id;
    if (releaseId === null) {
      return;
    }
    void (async () => {
      try {
        const data = await queryClient.fetchQuery(playgroundReleaseQuery(roomId, releaseId));
        // The release detail lists the first attempt first and retries after it.
        const newest = data.attempts.at(-1);
        if (newest === undefined) {
          toast.info(t('playground.inspector.noRun'));
          return;
        }
        openRun(newest.id);
      } catch (error) {
        toast.error(errorMessage(error));
      }
    })();
  };

  const jumpToMessage = (seq: string): void => {
    setHighlightSeq(seq);
    document.getElementById(`playground-message-${seq}`)?.scrollIntoView({ block: 'center', behavior: 'smooth' });
    if (!isWide) {
      setInspectorOpen(false);
    }
    window.setTimeout(() => {
      setHighlightSeq((current) => (current === seq ? null : current));
    }, 1_800);
  };

  const rememberDraft = (text: string, nextReplySeq: string | null): void => {
    if (text.length === 0 && nextReplySeq === null) {
      roomDrafts.delete(roomId);
      return;
    }
    roomDrafts.set(roomId, { text, replySeq: nextReplySeq });
  };

  const openAddMember = (): void => {
    setMemberSession((current) => current + 1);
    setAddMemberOpen(true);
  };
  const selectRoom = (next: string): void => {
    setRailOpen(false);
    onSelectRoom(next);
  };

  const rail = (
    <RoomRail
      rooms={rooms.data?.items ?? []}
      roomsPending={rooms.isPending}
      roomsRetrying={rooms.isFetching}
      roomsError={rooms.isError ? rooms.error : null}
      onRetryRooms={() => void rooms.refetch()}
      roomId={roomId}
      onSelectRoom={selectRoom}
      members={participants}
      membersPending={roomId.length > 0 && detail.isPending}
      senderId={effectiveSender}
      senderLocked={composerLocked}
      onSelectSender={setSenderId}
      onCreateRoom={onCreateRoom}
      onAddMember={openAddMember}
      onOpenSettings={() => setSettingsOpen(true)}
    />
  );

  const inspector =
    roomId.length === 0 ? null : (
      <Inspector
        roomId={roomId}
        runs={runs}
        runsTotal={invocations.data?.total ?? 0}
        runOffset={runOffset}
        runLimit={RUN_PAGE_SIZE}
        runsError={invocations.isError ? invocations.error : null}
        selectedRunId={selectedRunId}
        pinned={pinned}
        invocation={invocation}
        sends={sends}
        sendsLoading={invocationQuery.isPending}
        loading={invocationQuery.isPending && selectedRunId !== null}
        error={invocationQuery.isError ? invocationQuery.error : null}
        release={releaseDetail}
        releaseLoading={(invocation?.release_id ?? '') !== '' && releaseDetailQuery.isPending}
        releaseError={releaseDetailQuery.isError ? releaseDetailQuery.error : null}
        loadedSeqs={loadedSeqs}
        onSelectRun={(next) => onSelectRun(roomId, next)}
        onRunOffsetChange={setRunOffset}
        onClearPin={() => onSelectRun(roomId, null)}
        onJumpToMessage={jumpToMessage}
      />
    );

  return (
    <div
      className={css({
        display: 'flex',
        flex: '1 1 auto',
        flexDirection: 'column',
        minHeight: '360px',
        minWidth: '0',
        overflow: 'hidden',
        bg: 'surface',
      })}
    >
      <WorkspaceHeader
        room={room}
        pending={pending}
        roomId={roomId}
        wideRail={isMedium}
        showRailButton={!isMedium}
        showInspectorButton={!isWide && roomId.length > 0}
        releasePending={release.isPending}
        onRelease={() => release.mutate({ revision, throughSeq: latestInputSeq, count: pending })}
        onOpenRail={() => setRailOpen(true)}
        onOpenInspector={() => setInspectorOpen(true)}
      />

      <div className={css({ display: 'flex', flex: '1 1 auto', minHeight: '0', minWidth: '0' })}>
        {isMedium ? (
          <aside
            aria-label={t('playground.rooms.open')}
            className={css({
              width: '240px',
              flexShrink: '0',
              minHeight: '0',
              borderInlineEndWidth: '1px',
              borderColor: 'divider',
            })}
          >
            {rail}
          </aside>
        ) : null}

        <div
          className={css({ display: 'flex', flex: '1 1 auto', flexDirection: 'column', minWidth: '0', minHeight: '0' })}
        >
          {detail.isError ? (
            <div className={css({ flexShrink: '0', paddingInline: '4', paddingBlockStart: '3' })}>
              <Alert tone="error" title={t('common.requestFailed')}>
                {errorMessage(detail.error)}
              </Alert>
            </div>
          ) : null}
          {roomId.length === 0 ? (
            <div
              className={css({
                display: 'flex',
                flex: '1 1 auto',
                alignItems: 'center',
                justifyContent: 'center',
                padding: '4',
              })}
            >
              {rooms.isPending ? (
                <Spinner label={t('common.loading')} />
              ) : rooms.isError ? (
                <Alert
                  tone="error"
                  title={t('playground.rooms.loadFailed')}
                  action={
                    <Button
                      type="button"
                      variant="outline"
                      color="secondary"
                      size="sm"
                      loading={rooms.isFetching}
                      loadingLabel={t('common.loading')}
                      onClick={() => void rooms.refetch()}
                    >
                      {t('common.retry')}
                    </Button>
                  }
                >
                  {errorMessage(rooms.error)}
                </Alert>
              ) : (rooms.data?.items.length ?? 0) === 0 ? (
                <Empty
                  icon={<ChatIcon />}
                  title={t('playground.rooms.empty')}
                  description={t('playground.rooms.select')}
                  action={
                    <Button type="button" iconStart={<PlusIcon />} onClick={onCreateRoom}>
                      {t('playground.rooms.create')}
                    </Button>
                  }
                />
              ) : (
                <Empty
                  icon={<ChatIcon />}
                  title={t('playground.rooms.select')}
                  description={t('playground.timeline.selectRoom')}
                />
              )}
            </div>
          ) : (
            <>
              <Timeline
                roomId={roomId}
                messages={messages}
                pending={messagePages.isPending}
                error={messagePages.isError ? messagePages.error : null}
                hasNextPage={messagePages.hasNextPage}
                fetchingOlder={messagePages.isFetchingNextPage}
                onLoadOlder={() => void messagePages.fetchNextPage()}
                onReply={(item) => {
                  if (!composerLocked) {
                    setReplySeq(item.seq);
                    rememberDraft(draft, item.seq);
                  }
                }}
                onViewRun={viewMessageRun}
                replyLocked={composerLocked}
                activeInvocationId={pinned ? (invocation?.id ?? selectedRunId) : null}
                activeReleaseId={pinned ? (invocation?.release_id ?? null) : null}
                highlightSeq={highlightSeq}
              />
              {detail.data === undefined ? null : (
                <Composer
                  roomId={roomId}
                  members={members}
                  senderId={shown.sender_id.length > 0 ? shown.sender_id : effectiveSender}
                  draft={shown.text}
                  replySeq={shown.reply_to_seq}
                  replyName={replyName}
                  replyExcerpt={replyTarget === undefined ? null : messageExcerpt(replyTarget)}
                  attachments={shown.asset_ids}
                  unresolved={unresolved !== null}
                  locked={composerLocked}
                  uploading={uploading}
                  submitting={submit.isPending}
                  sendBlocked={sendBlocked}
                  onSelectSender={setSenderId}
                  onAddMember={openAddMember}
                  onChangeDraft={(text) => {
                    setDraft(text);
                    rememberDraft(text, replySeq);
                  }}
                  onClearReply={() => {
                    setReplySeq(null);
                    rememberDraft(draft, null);
                  }}
                  onRemoveAttachment={attachment.remove}
                  onAttach={(files) => attachment.attach(files, composerLocked)}
                  onSend={send}
                  onDiscardUnresolved={() => {
                    messageKey.settle();
                    setUnresolved(null);
                  }}
                />
              )}
            </>
          )}
        </div>

        {isWide && inspector !== null ? (
          <aside
            aria-label={t('playground.inspector.heading')}
            className={css({
              width: '320px',
              flexShrink: '0',
              minHeight: '0',
              borderInlineStartWidth: '1px',
              borderColor: 'divider',
            })}
          >
            {inspector}
          </aside>
        ) : null}
      </div>

      {isMedium ? null : (
        <Drawer open={railOpen} onOpenChange={setRailOpen} side="start" title={t('playground.rooms.open')}>
          {rail}
        </Drawer>
      )}
      {isWide || inspector === null ? null : (
        <Drawer
          open={inspectorOpen}
          onOpenChange={setInspectorOpen}
          side="end"
          title={t('playground.inspector.heading')}
          hideTitle
        >
          {inspector}
        </Drawer>
      )}

      <AddMemberDialog
        open={addMemberOpen}
        onOpenChange={setAddMemberOpen}
        session={memberSession}
        roomId={roomId}
        requestKey={participantKey}
        onAdded={(memberId) => {
          setAddMemberOpen(false);
          setSenderId(memberId);
        }}
      />
      <RoomSettingsDialog
        open={settingsOpen}
        onOpenChange={setSettingsOpen}
        roomId={roomId}
        room={room}
        detail={detail.data}
      />
    </div>
  );
}
