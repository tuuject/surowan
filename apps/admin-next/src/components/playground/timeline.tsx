import { Alert } from '@tuuject/koi-react/alert';
import { Button } from '@tuuject/koi-react/button';
import { Empty } from '@tuuject/koi-react/empty';
import { Spinner } from '@tuuject/koi-react/spinner';
import { css } from '@tuuject/koi-react/styled-system/css';
import { type ReactElement, useMemo } from 'react';
import { useTranslation } from 'react-i18next';
import { ChatIcon } from '@/components/icons';
import type { PlaygroundTimelineItem } from '@/lib/api/playground.ts';
import { errorMessage } from '@/lib/errors';
import { MessageRow } from './message.tsx';
import { dayKey, formatDay } from './shared.tsx';

interface TimelineProps {
  readonly roomId: string;
  readonly messages: readonly PlaygroundTimelineItem[];
  readonly pending: boolean;
  readonly error: unknown;
  readonly hasNextPage: boolean;
  readonly fetchingOlder: boolean;
  readonly onLoadOlder: () => void;
  readonly onReply: (item: PlaygroundTimelineItem) => void;
  readonly onViewRun: (item: PlaygroundTimelineItem) => void;
  readonly replyLocked: boolean;
  readonly activeInvocationId: string | null;
  readonly activeReleaseId: string | null;
  readonly highlightSeq: string | null;
}

type Row =
  | { readonly kind: 'day'; readonly key: string; readonly label: string }
  | { readonly kind: 'message'; readonly key: string; readonly item: PlaygroundTimelineItem };

/**
 * The room log, oldest at the top. The outer scroll box is a column-reverse
 * flex container, so the browser keeps the view pinned to the newest message
 * while the user is at the bottom, with no scroll effect; its single inner list
 * stays in chronological DOM order for focus and screen readers.
 */
export function Timeline({
  roomId,
  messages,
  pending,
  error,
  hasNextPage,
  fetchingOlder,
  onLoadOlder,
  onReply,
  onViewRun,
  replyLocked,
  activeInvocationId,
  activeReleaseId,
  highlightSeq,
}: TimelineProps): ReactElement {
  const { t, i18n } = useTranslation();
  const bySeq = useMemo(() => new Map(messages.map((item) => [item.seq, item])), [messages]);
  const rows = useMemo(() => {
    const out: Row[] = [];
    let currentDay = '';
    for (const item of messages) {
      const day = dayKey(item.created_at);
      if (day !== currentDay) {
        currentDay = day;
        // Two groups can share a local day across a clock change; the first
        // message id keeps the separator keys distinct.
        out.push({
          kind: 'day',
          key: `day-${day}-${item.message_id}`,
          label: formatDay(item.created_at, i18n.language),
        });
      }
      out.push({ kind: 'message', key: item.message_id, item });
    }
    return out;
  }, [messages, i18n.language]);

  if (pending && messages.length === 0) {
    return (
      <div className={css({ display: 'flex', flex: '1 1 auto', alignItems: 'center', justifyContent: 'center' })}>
        <Spinner label={t('common.loading')} />
      </div>
    );
  }

  return (
    <div className={css({ display: 'flex', flex: '1 1 auto', minHeight: '0', flexDirection: 'column' })}>
      {error === undefined || error === null ? null : (
        <div className={css({ flexShrink: '0', paddingInline: '4', paddingBlockStart: '3' })}>
          <Alert tone="error" title={t('playground.timeline.loadFailed')}>
            {errorMessage(error)}
          </Alert>
        </div>
      )}
      {messages.length === 0 ? (
        <div
          className={css({
            display: 'flex',
            flex: '1 1 auto',
            alignItems: 'center',
            justifyContent: 'center',
            padding: '4',
          })}
        >
          <Empty icon={<ChatIcon />} title={t('playground.timeline.empty')} />
        </div>
      ) : (
        <div
          className={css({
            display: 'flex',
            flex: '1 1 auto',
            minHeight: '0',
            flexDirection: 'column-reverse',
            overflowY: 'auto',
            paddingInline: '4',
            paddingBlock: '4',
          })}
        >
          <ol
            aria-label={t('playground.timeline.heading')}
            className={css({
              display: 'flex',
              width: '100%',
              flexDirection: 'column',
              listStyle: 'none',
              margin: '0',
              padding: '0',
            })}
          >
            {hasNextPage ? (
              <li className={css({ display: 'flex', justifyContent: 'center', paddingBlock: '2' })}>
                <Button
                  type="button"
                  variant="ghost"
                  color="secondary"
                  loading={fetchingOlder}
                  loadingLabel={t('common.loading')}
                  onClick={onLoadOlder}
                >
                  {t('playground.timeline.loadOlder')}
                </Button>
              </li>
            ) : null}
            {rows.map((row) =>
              row.kind === 'day' ? (
                <li key={row.key} className={css({ display: 'flex', justifyContent: 'center', paddingBlock: '2' })}>
                  <span className={css({ textStyle: 'small', color: 'text-muted' })}>{row.label}</span>
                </li>
              ) : (
                <MessageRow
                  key={row.key}
                  roomId={roomId}
                  item={row.item}
                  replyTarget={row.item.reply_to_seq === null ? undefined : bySeq.get(row.item.reply_to_seq)}
                  active={
                    row.item.sent_by_bot
                      ? row.item.invocation_id !== null && row.item.invocation_id === activeInvocationId
                      : row.item.release_id !== null && row.item.release_id === activeReleaseId
                  }
                  highlighted={row.item.seq === highlightSeq}
                  replyLocked={replyLocked}
                  onReply={onReply}
                  onViewRun={onViewRun}
                />
              ),
            )}
          </ol>
        </div>
      )}
    </div>
  );
}
