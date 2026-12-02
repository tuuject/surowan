import { Button, IconButton } from '@tuuject/koi-react/button';
import { css, cx } from '@tuuject/koi-react/styled-system/css';
import type { ReactElement } from 'react';
import { useTranslation } from 'react-i18next';
import { ChatIcon, PulseIcon } from '@/components/icons';
import type { PlaygroundRoom } from '@/lib/api/playground.ts';
import { RoomStatus } from './room-status.tsx';

interface WorkspaceHeaderProps {
  readonly room: PlaygroundRoom | undefined;
  readonly pending: number;
  readonly roomId: string;
  readonly wideRail: boolean;
  readonly showRailButton: boolean;
  readonly showInspectorButton: boolean;
  readonly releasePending: boolean;
  readonly onRelease: () => void;
  readonly onOpenRail: () => void;
  readonly onOpenInspector: () => void;
}

/** The workspace title bar: page and room title, the room status, and the one primary action. */
export function WorkspaceHeader({
  room,
  pending,
  roomId,
  wideRail,
  showRailButton,
  showInspectorButton,
  releasePending,
  onRelease,
  onOpenRail,
  onOpenInspector,
}: WorkspaceHeaderProps): ReactElement {
  const { t } = useTranslation();
  return (
    <header
      className={css({
        display: 'flex',
        flexWrap: 'wrap',
        alignItems: 'center',
        columnGap: '4',
        rowGap: '2',
        flexShrink: '0',
        paddingInlineStart: wideRail ? '3' : '4',
        paddingInlineEnd: '4',
        paddingBlock: '2',
        borderBottomWidth: '1px',
        borderColor: 'divider',
        minWidth: '0',
      })}
    >
      <h1
        className={cx(
          css({ margin: '0', textStyle: 'heading-3', color: 'text', flexShrink: '0' }),
          wideRail ? TITLE_RAIL : TITLE_ROW,
        )}
      >
        {t('playground.title')}
      </h1>
      {room === undefined ? null : (
        <div
          className={cx(
            css({
              display: 'flex',
              flexWrap: 'wrap',
              alignItems: 'center',
              gap: '2',
              minWidth: '0',
              flex: '1 1 0%',
            }),
            wideRail ? undefined : ROOM_ROW,
          )}
        >
          <h2
            dir="auto"
            className={css({ margin: '0', textStyle: 'body', color: 'text', minWidth: '0', truncate: true })}
          >
            {room.title}
          </h2>
          <RoomStatus room={room} pending={pending} />
        </div>
      )}
      <div
        className={css({
          display: 'flex',
          flexWrap: 'wrap',
          alignItems: 'center',
          gap: '2',
          marginInlineStart: 'auto',
          flexShrink: '0',
        })}
      >
        {showRailButton ? (
          <IconButton
            label={t('playground.rooms.open')}
            icon={<ChatIcon />}
            variant="ghost"
            color="secondary"
            onClick={onOpenRail}
          />
        ) : null}
        {showInspectorButton ? (
          <IconButton
            label={t('playground.inspector.heading')}
            icon={<PulseIcon />}
            variant="ghost"
            color="secondary"
            onClick={onOpenInspector}
          />
        ) : null}
        <Button
          type="button"
          onClick={onRelease}
          disabled={roomId.length === 0 || pending === 0 || releasePending}
          loading={releasePending}
          loadingLabel={t('common.working')}
        >
          {pending === 0 ? t('playground.room.releaseIdle') : t('playground.room.release', { count: pending })}
        </Button>
      </div>
    </header>
  );
}

const TITLE_RAIL = css({ width: '228px' });
/** Below the three-column width the room line takes its own row, so its status never wraps alone. */
const ROOM_ROW = css({ flexBasis: '100%' });
const TITLE_ROW = css({ flexBasis: '100%' });
