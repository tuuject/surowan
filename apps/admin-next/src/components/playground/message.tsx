import { Button } from '@tuuject/koi-react/button';
import { ChatBubble } from '@tuuject/koi-react/chat-bubble';
import { css } from '@tuuject/koi-react/styled-system/css';
import type { TFunction } from 'i18next';
import type { ReactElement } from 'react';
import { useTranslation } from 'react-i18next';
import { type BadgeSemantic, ToneBadge } from '@/components/business';
import type { PlaygroundTimelineItem } from '@/lib/api/playground.ts';
import { playgroundAssetUrl } from '@/lib/api/playground.ts';
import { formatTime, kindLabel } from '@/lib/format';
import { MemberAvatar } from './member-avatar.tsx';
import { formatClock, messageExcerpt } from './shared.tsx';

interface MessageRowProps {
  readonly roomId: string;
  readonly item: PlaygroundTimelineItem;
  readonly replyTarget: PlaygroundTimelineItem | undefined;
  readonly active: boolean;
  readonly highlighted: boolean;
  readonly replyLocked: boolean;
  readonly onReply: (item: PlaygroundTimelineItem) => void;
  readonly onViewRun: (item: PlaygroundTimelineItem) => void;
}

export function MessageRow({
  roomId,
  item,
  replyTarget,
  active,
  highlighted,
  replyLocked,
  onReply,
  onViewRun,
}: MessageRowProps): ReactElement {
  const { t } = useTranslation();
  const name = item.sender?.name ?? (item.sent_by_bot ? t('playground.members.bot') : '—');
  const badge = messageBadge(item, t);
  const canViewRun = item.sent_by_bot ? item.invocation_id !== null : item.release_id !== null;
  const replyName =
    replyTarget === undefined
      ? null
      : (replyTarget.sender?.name ?? (replyTarget.sent_by_bot ? t('playground.members.bot') : '—'));

  return (
    <li
      id={`playground-message-${item.seq}`}
      className={css({
        position: 'relative',
        display: 'flex',
        alignItems: 'flex-start',
        gap: '3',
        minWidth: '0',
        paddingBlock: '2',
        paddingInlineStart: '2',
        paddingInlineEnd: '1',
        bg: highlighted ? 'action-subtle' : 'transparent',
        borderRadius: 'lg',
        transitionProperty: 'background-color',
        transitionDuration: 'fast',
        '& [data-message-actions]': { opacity: '0', transitionProperty: 'opacity', transitionDuration: 'fast' },
        '&:hover [data-message-actions]': { opacity: '1' },
        '&:focus-within [data-message-actions]': { opacity: '1' },
        '@media (hover: none)': { '& [data-message-actions]': { opacity: '1' } },
      })}
    >
      <MemberAvatar
        id={item.sender?.id ?? item.message_id}
        name={name}
        isBot={item.sent_by_bot || item.sender?.is_bot === true}
        size="md"
      />
      <div
        className={css({
          display: 'flex',
          flexDirection: 'column',
          alignItems: 'flex-start',
          gap: '1',
          minWidth: '0',
          flex: '1',
        })}
      >
        <div
          className={css({
            display: 'flex',
            alignSelf: 'stretch',
            flexWrap: 'wrap',
            alignItems: 'center',
            columnGap: '2',
            rowGap: '1',
          })}
        >
          <span dir="auto" className={css({ textStyle: 'label', color: 'text', overflowWrap: 'anywhere' })}>
            {name}
          </span>
          <time
            dateTime={item.created_at}
            title={formatTime(item.created_at)}
            className={css({ textStyle: 'small', color: 'text-muted', fontVariantNumeric: 'tabular-nums' })}
          >
            {formatClock(item.created_at)}
          </time>
          {badge === null ? null : <ToneBadge tone={badge.tone}>{badge.label}</ToneBadge>}
          <div
            data-message-actions
            className={css({ display: 'flex', flexWrap: 'wrap', gap: '1', marginInlineStart: 'auto' })}
          >
            <Button
              type="button"
              variant="ghost"
              color="secondary"
              size="sm"
              disabled={replyLocked}
              onClick={() => onReply(item)}
            >
              {t('playground.timeline.reply')}
            </Button>
            {canViewRun ? (
              <Button type="button" variant="ghost" color="secondary" size="sm" onClick={() => onViewRun(item)}>
                {t('playground.timeline.viewRun')}
              </Button>
            ) : null}
          </div>
        </div>

        <div className={css({ position: 'relative', maxWidth: '100%', minWidth: '0' })}>
          {active ? <span aria-hidden="true" className={RUN_BAR} /> : null}
          <ChatBubble side="received" dir="auto" className={item.sent_by_bot ? BOT_BUBBLE : MESSAGE_BUBBLE}>
            {item.reply_to_seq === null ? null : (
              <div
                className={css({
                  marginBlockEnd: '1',
                  paddingInlineStart: '2',
                  borderInlineStartWidth: '2px',
                  borderInlineStartColor: 'border-control',
                })}
              >
                <p className={css({ margin: '0', textStyle: 'small', color: 'text-muted', overflowWrap: 'anywhere' })}>
                  {replyTarget === undefined
                    ? t('playground.timeline.replyToOlder', { seq: item.reply_to_seq })
                    : t('playground.timeline.replyTo', {
                        name: replyName ?? '',
                        excerpt: messageExcerpt(replyTarget),
                      })}
                </p>
              </div>
            )}
            {item.text === null || item.text.length === 0 ? null : (
              <p dir="auto" className={css({ margin: '0', whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' })}>
                {item.text}
              </p>
            )}
            {item.caption === null || item.caption.length === 0 ? null : (
              <p
                dir="auto"
                className={css({
                  margin: '0',
                  marginBlockStart: item.text === null || item.text.length === 0 ? '0' : '1',
                  whiteSpace: 'pre-wrap',
                  overflowWrap: 'anywhere',
                })}
              >
                {item.caption}
              </p>
            )}
            {item.media.length === 0 ? null : (
              <div className={css({ display: 'flex', flexWrap: 'wrap', gap: '2', marginBlockStart: '2' })}>
                {item.media.map((media) =>
                  media.asset_id === null ? (
                    <p
                      key={media.media_id}
                      className={css({
                        margin: '0',
                        textStyle: 'small',
                        color: 'text-muted',
                        overflowWrap: 'anywhere',
                      })}
                    >
                      {t('playground.timeline.unsupportedMedia', { kind: kindLabel(media.kind) })}
                    </p>
                  ) : (
                    <a
                      key={media.media_id}
                      href={playgroundAssetUrl(roomId, media.asset_id)}
                      target="_blank"
                      rel="noreferrer"
                      className={css({
                        display: 'block',
                        overflow: 'hidden',
                        borderRadius: 'lg',
                        bg: 'surface-muted',
                        _focusVisible: { outline: '2px solid', outlineColor: 'focus-ring', outlineOffset: '2px' },
                      })}
                    >
                      <img
                        src={playgroundAssetUrl(roomId, media.asset_id)}
                        alt={kindLabel(media.kind)}
                        className={css({ display: 'block', width: '120px', height: '120px', objectFit: 'cover' })}
                      />
                    </a>
                  ),
                )}
              </div>
            )}
          </ChatBubble>
        </div>
      </div>
    </li>
  );
}

/**
 * Only the states a reader must act on get a badge. A held input is waiting for
 * the release button; a failed send is something to look at. `released` and
 * `success` are the normal outcome and stay unmarked.
 */
const MESSAGE_BUBBLE = css({ maxWidth: '100%' });
/** A straight run marker in the gutter beside the bubble; only a pinned run draws it. */
const RUN_BAR = css({
  position: 'absolute',
  insetInlineStart: '-8px',
  top: '4px',
  bottom: '4px',
  width: '3px',
  borderRadius: 'full',
  bg: 'action',
});
/** The bot's bubble wears a soft action tint; it stays a received bubble, not a filled one. */
const BOT_BUBBLE = css({ maxWidth: '100%', bg: 'action-subtle' });

function messageBadge(
  item: PlaygroundTimelineItem,
  t: TFunction,
): { readonly label: string; readonly tone: BadgeSemantic } | null {
  if (item.sent_by_bot) {
    switch (item.send_state) {
      case 'pending':
        return { label: t('playground.timeline.sending'), tone: 'info' };
      case 'error':
        return { label: t('playground.timeline.sendFailed'), tone: 'danger' };
      case 'outcome_unknown':
        return { label: t('playground.timeline.outcomeUnknown'), tone: 'warning' };
      default:
        return null;
    }
  }
  switch (item.input_state) {
    case 'held':
      return { label: t('playground.timeline.held'), tone: 'warning' };
    case 'expired':
      return { label: t('playground.timeline.expired'), tone: 'neutral' };
    default:
      return null;
  }
}
