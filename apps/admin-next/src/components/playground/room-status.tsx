import { Badge } from '@tuuject/koi-react/badge';
import { css } from '@tuuject/koi-react/styled-system/css';
import type { ReactElement } from 'react';
import { useTranslation } from 'react-i18next';
import type { PlaygroundRoom } from '@/lib/api/playground.ts';

/**
 * Running beats queued beats pending. The word always travels with the dot, so
 * the colour is never the only signal.
 */
export function RoomStatus({
  room,
  pending,
}: {
  readonly room: PlaygroundRoom;
  readonly pending: number;
}): ReactElement {
  const { t } = useTranslation();
  const kind =
    (room.running_invocations ?? 0) > 0
      ? 'running'
      : (room.queued_invocations ?? 0) > 0
        ? 'queued'
        : pending > 0
          ? 'pending'
          : 'idle';
  const tone = kind === 'running' || kind === 'queued' ? 'primary' : kind === 'pending' ? 'warning' : 'neutral';
  const label =
    kind === 'running'
      ? t('playground.room.statusRunning')
      : kind === 'queued'
        ? t('playground.room.statusQueued')
        : kind === 'pending'
          ? t('playground.room.statusPending', { count: pending })
          : t('playground.room.statusIdle');
  return (
    <Badge tone={tone} className={css({ flexShrink: '0', fontVariantNumeric: 'tabular-nums' })}>
      {label}
    </Badge>
  );
}
