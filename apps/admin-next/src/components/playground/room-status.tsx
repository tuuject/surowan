import { css, cx } from '@tuuject/koi-react/styled-system/css';
import type { ReactElement } from 'react';
import { useTranslation } from 'react-i18next';
import type { PlaygroundRoom } from '@/lib/api/playground.ts';

/** Dots are static classes: Panda cannot extract a colour chosen at runtime. */
const DOTS = {
  active: css({ bg: 'action' }),
  waiting: css({ bg: 'warning-solid' }),
  idle: css({ bg: 'border-control' }),
} as const;
const TEXT = {
  active: css({ color: 'text-brand' }),
  waiting: css({ color: 'warning-text' }),
  idle: css({ color: 'text-muted' }),
} as const;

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
  const tone = kind === 'running' || kind === 'queued' ? 'active' : kind === 'pending' ? 'waiting' : 'idle';
  const label =
    kind === 'running'
      ? t('playground.room.statusRunning')
      : kind === 'queued'
        ? t('playground.room.statusQueued')
        : kind === 'pending'
          ? t('playground.room.statusPending', { count: pending })
          : t('playground.room.statusIdle');
  return (
    <span className={css({ display: 'inline-flex', alignItems: 'center', gap: '2', flexShrink: '0' })}>
      <span aria-hidden="true" className={cx(css({ width: '6px', height: '6px', borderRadius: 'full' }), DOTS[tone])} />
      <span className={cx(css({ textStyle: 'small', fontVariantNumeric: 'tabular-nums' }), TEXT[tone])}>{label}</span>
    </span>
  );
}
