import { Alert } from '@tuuject/koi-react/alert';
import { Button, IconButton } from '@tuuject/koi-react/button';
import { PlusIcon } from '@tuuject/koi-react/icons';
import { Spinner } from '@tuuject/koi-react/spinner';
import { css, cx } from '@tuuject/koi-react/styled-system/css';
import type { ReactElement } from 'react';
import { useTranslation } from 'react-i18next';
import { useTextDirection } from '@/components/app-direction';
import { SettingsIcon } from '@/components/icons';
import type { PlaygroundParticipant, PlaygroundRoom } from '@/lib/api/playground.ts';

interface RoomRailProps {
  readonly rooms: readonly PlaygroundRoom[];
  readonly roomsPending: boolean;
  readonly roomsRetrying: boolean;
  readonly roomsError: unknown;
  readonly onRetryRooms: () => void;
  readonly roomId: string;
  readonly onSelectRoom: (roomId: string) => void;
  readonly members: readonly PlaygroundParticipant[];
  readonly membersPending: boolean;
  readonly senderId: string;
  readonly senderLocked: boolean;
  readonly onSelectSender: (memberId: string) => void;
  readonly onCreateRoom: () => void;
  readonly onAddMember: () => void;
  readonly onOpenSettings: () => void;
}

/** A full-width rail row: Button wraps its children in one label span, so the row's layout lives on that span. */
const RAIL_ROW = css({
  width: '100%',
  justifyContent: 'flex-start',
  gap: '2',
  '& > span': {
    display: 'flex',
    alignItems: 'center',
    gap: '2',
    flex: '1',
    minWidth: '0',
    textAlign: 'start',
  },
});

/** The lists scroll independently; 4px of padding keeps focus rings inside the clip. */
const RAIL_SCROLL = css({
  flex: '1 1 auto',
  minHeight: '0',
  overflowY: 'auto',
  padding: '1',
  margin: '-1',
});

/** With a room selected the rooms list may take at most half the rail, so members stay reachable. */
const ROOMS_SPLIT = css({
  display: 'flex',
  flexDirection: 'column',
  flex: '0 1 auto',
  maxHeight: '50%',
  minHeight: '0',
});
const ROOMS_FULL = css({ display: 'flex', flexDirection: 'column', flex: '1 1 auto', minHeight: '0' });
const MEMBERS = css({ display: 'flex', flexDirection: 'column', flex: '1 1 auto', minHeight: '0' });

/**
 * Room titles follow the rail's reading direction even when the title itself is
 * LTR, so the presence of a count never moves the title's start edge.
 */
const ROOM_TITLE = css({
  flex: '1',
  minWidth: '0',
  truncate: true,
  textAlign: 'start',
});

/** The rail: rooms, then the people who can speak in the room, then its settings. */
export function RoomRail({
  rooms,
  roomsPending,
  roomsRetrying,
  roomsError,
  onRetryRooms,
  roomId,
  onSelectRoom,
  members,
  membersPending,
  senderId,
  senderLocked,
  onSelectSender,
  onCreateRoom,
  onAddMember,
  onOpenSettings,
}: RoomRailProps): ReactElement {
  const { t } = useTranslation();
  const direction = useTextDirection();
  const roomSelected = roomId.length > 0;

  return (
    <div className={css({ display: 'flex', flexDirection: 'column', height: '100%', minHeight: '0' })}>
      <div
        className={css({
          display: 'flex',
          flex: '1 1 auto',
          minHeight: '0',
          flexDirection: 'column',
          gap: '5',
          overflow: 'hidden',
          padding: '3',
        })}
      >
        <section
          aria-labelledby="playground-rooms-heading"
          className={cx(css({ minWidth: '0' }), roomSelected ? ROOMS_SPLIT : ROOMS_FULL)}
        >
          <SectionHeading
            id="playground-rooms-heading"
            title={t('playground.rooms.heading')}
            action={
              <IconButton
                label={t('playground.rooms.create')}
                icon={<PlusIcon />}
                variant="ghost"
                color="secondary"
                onClick={onCreateRoom}
              />
            }
          />
          {roomsPending ? <Spinner size="sm" /> : null}
          {roomsError === undefined || roomsError === null ? null : (
            <Alert
              tone="error"
              action={
                <Button
                  type="button"
                  variant="outline"
                  color="secondary"
                  size="sm"
                  loading={roomsRetrying}
                  loadingLabel={t('common.loading')}
                  onClick={onRetryRooms}
                >
                  {t('common.retry')}
                </Button>
              }
            >
              {t('playground.rooms.loadFailed')}
            </Alert>
          )}
          {!roomsPending && roomsError === null && rooms.length === 0 ? (
            <p className={css({ margin: '0', textStyle: 'small', color: 'text-muted' })}>
              {t('playground.rooms.empty')}
            </p>
          ) : null}
          <nav aria-label={t('playground.rooms.heading')} className={RAIL_SCROLL}>
            <ul className={css({ display: 'flex', flexDirection: 'column', gap: '1' })}>
              {rooms.map((entry) => {
                const selected = entry.id === roomId;
                const held = entry.held_count ?? 0;
                const descriptionId = `playground-room-pending-${entry.id}`;
                return (
                  <li key={entry.id}>
                    <Button
                      type="button"
                      variant={selected ? 'soft' : 'ghost'}
                      color={selected ? 'primary' : 'secondary'}
                      className={RAIL_ROW}
                      aria-current={selected ? 'page' : undefined}
                      aria-describedby={held > 0 ? descriptionId : undefined}
                      onClick={() => onSelectRoom(entry.id)}
                    >
                      <span dir={direction} className={ROOM_TITLE}>
                        <bdi dir="auto">{entry.title}</bdi>
                      </span>
                      {held > 0 ? (
                        <span
                          aria-hidden="true"
                          className={css({
                            flexShrink: '0',
                            textStyle: 'small',
                            fontVariantNumeric: 'tabular-nums',
                            color: selected ? 'on-primary-soft' : 'text-muted',
                          })}
                        >
                          {held}
                        </span>
                      ) : null}
                    </Button>
                    {held > 0 ? (
                      <span id={descriptionId} className={css({ srOnly: true })}>
                        {t('playground.room.statusPending', { count: held })}
                      </span>
                    ) : null}
                  </li>
                );
              })}
            </ul>
          </nav>
        </section>

        {roomSelected ? (
          <section aria-labelledby="playground-members-heading" className={MEMBERS}>
            <SectionHeading
              id="playground-members-heading"
              title={t('playground.members.heading')}
              action={
                <IconButton
                  label={t('playground.members.add')}
                  icon={<PlusIcon />}
                  variant="ghost"
                  color="secondary"
                  onClick={onAddMember}
                />
              }
            />
            {membersPending ? <Spinner size="sm" /> : null}
            {!membersPending && members.length === 0 ? (
              <p className={css({ margin: '0', textStyle: 'small', color: 'text-muted' })}>
                {t('playground.members.empty')}
              </p>
            ) : null}
            <div className={RAIL_SCROLL}>
              <ul className={css({ display: 'flex', flexDirection: 'column', gap: '1' })}>
                {members.map((member) => {
                  const current = !member.is_bot && member.id === senderId;
                  const role = member.is_bot
                    ? t('playground.members.bot')
                    : member.role === 'admin'
                      ? t('playground.members.admin')
                      : null;
                  const content = (
                    <>
                      <span dir="auto" className={css({ minWidth: '0', truncate: true })}>
                        {member.name}
                      </span>
                      {role === null ? null : (
                        <span className={css({ marginInlineStart: 'auto', textStyle: 'small', color: 'text-muted' })}>
                          {role}
                        </span>
                      )}
                    </>
                  );
                  return (
                    <li key={member.id}>
                      {member.is_bot ? (
                        <div
                          className={css({
                            display: 'flex',
                            alignItems: 'center',
                            gap: '2',
                            paddingInline: '4',
                            h: '36px',
                          })}
                        >
                          {content}
                        </div>
                      ) : (
                        <Button
                          type="button"
                          variant={current ? 'soft' : 'ghost'}
                          color={current ? 'primary' : 'secondary'}
                          aria-pressed={current}
                          disabled={senderLocked}
                          className={RAIL_ROW}
                          onClick={() => onSelectSender(member.id)}
                        >
                          {content}
                        </Button>
                      )}
                    </li>
                  );
                })}
              </ul>
            </div>
          </section>
        ) : null}
      </div>

      {roomSelected ? (
        <div className={css({ flexShrink: '0', borderTopWidth: '1px', borderColor: 'divider', padding: '2' })}>
          <Button
            type="button"
            variant="ghost"
            color="secondary"
            className={css({ width: '100%', justifyContent: 'flex-start', gap: '2' })}
            iconStart={<SettingsIcon />}
            onClick={onOpenSettings}
          >
            {t('playground.room.settings')}
          </Button>
        </div>
      ) : null}
    </div>
  );
}

function SectionHeading({
  id,
  title,
  action,
}: {
  readonly id: string;
  readonly title: string;
  readonly action: ReactElement;
}): ReactElement {
  return (
    <div className={css({ display: 'flex', alignItems: 'center', gap: '2', marginBlockEnd: '1' })}>
      <h2 id={id} className={css({ flex: '1', margin: '0', textStyle: 'label', color: 'text' })}>
        {title}
      </h2>
      {action}
    </div>
  );
}
