import { useMutation, useQueryClient } from '@tanstack/react-query';
import { Button } from '@tuuject/koi-react/button';
import { ChevronRightIcon } from '@tuuject/koi-react/icons';
import { Spinner } from '@tuuject/koi-react/spinner';
import { css, cx } from '@tuuject/koi-react/styled-system/css';
import { sizes } from '@tuuject/koi-tokens/dimensions';
import { type ReactElement, type ReactNode, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { StateBadge, TechText, TimeText } from '@/components/business';
import { disclosureChevronClass } from '@/components/icons';
import type { PlaygroundInvocation, PlaygroundReleaseDetail, PlaygroundSend } from '@/lib/api/playground.ts';
import { retryPlaygroundRelease } from '@/lib/api/playground.ts';
import { errorMessage } from '@/lib/errors';
import { formatCost, formatDuration, formatNumber, kindLabel, stateLabel } from '@/lib/format';
import { toast } from '@/lib/toast.ts';

export function RunDetails({
  roomId,
  invocation,
  sends,
  sendsLoading,
  release,
  releaseLoading,
  releaseError,
  loadedSeqs,
  onSelectRun,
  onJumpToMessage,
}: {
  readonly roomId: string;
  readonly invocation: PlaygroundInvocation;
  readonly sends: readonly PlaygroundSend[];
  readonly sendsLoading: boolean;
  readonly release: PlaygroundReleaseDetail['release'] | null;
  readonly releaseLoading: boolean;
  readonly releaseError: unknown;
  readonly loadedSeqs: ReadonlySet<string>;
  readonly onSelectRun: (runId: string) => void;
  readonly onJumpToMessage: (seq: string) => void;
}): ReactElement {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const retry = useMutation({
    // A retry is addressed by the attempt's Release. The key names the attempt
    // being retried, so a click after a lost response replays that retry
    // instead of asking for a second one.
    mutationFn: (releaseId: string) =>
      retryPlaygroundRelease(roomId, releaseId, { attempt_key: `retry-of-${invocation.id}` }),
    onSuccess: (result, releaseId) => {
      toast.success(t('playground.inspector.retried', { id: result.invocation_id }));
      onSelectRun(result.invocation_id);
      void queryClient.invalidateQueries({ queryKey: ['playground-invocations', roomId] });
      void queryClient.invalidateQueries({ queryKey: ['playground-room', roomId] });
      void queryClient.invalidateQueries({ queryKey: ['playground-release', roomId, releaseId] });
    },
    onError: (failure) => toast.error(t('playground.inspector.retryRefused', { reason: errorMessage(failure) })),
  });

  const started = invocation.started_at === null ? null : new Date(invocation.started_at).getTime();
  const finished = invocation.finished_at === null ? null : new Date(invocation.finished_at).getTime();
  const duration =
    started !== null && finished !== null && Number.isFinite(started) && Number.isFinite(finished)
      ? finished - started
      : null;
  const canRetry = invocation.release_id !== null && (invocation.state === 'failed' || invocation.state === 'aborted');
  const showReason = invocation.completion_reason !== null && invocation.completion_reason !== invocation.state;
  const sendsFailed = sends.some((send) => send.state === 'error' || send.state === 'outcome_unknown');
  const sentNothing = !sendsLoading && sends.length === 0 && invocation.state === 'completed';
  const releaseStatus =
    invocation.release_id === null
      ? t('playground.inspector.releaseNone')
      : releaseLoading
        ? t('playground.inspector.loading')
        : releaseError !== undefined && releaseError !== null
          ? t('playground.inspector.releaseFailed')
          : t('playground.inspector.releaseDone');
  const sendsStatus = sendsLoading
    ? t('playground.inspector.loading')
    : sendsFailed
      ? t('playground.inspector.sendFailedStatus')
      : sends.length > 0
        ? t('playground.inspector.sendCount', { count: sends.length })
        : t('playground.inspector.sendNone');

  return (
    <div className={css({ display: 'flex', flexDirection: 'column', gap: '5', minWidth: '0' })}>
      <div className={css({ display: 'flex', flexDirection: 'column', gap: '1' })}>
        <span className={css({ textStyle: 'small', color: 'text-muted' })}>{t('playground.inspector.tokenUsage')}</span>
        <span className={css({ textStyle: 'heading-2', color: 'text', fontVariantNumeric: 'tabular-nums' })}>
          <TechText>{formatNumber(invocation.total_tokens)}</TechText>
        </span>
      </div>

      <div className={css({ display: 'flex', flexWrap: 'wrap', columnGap: '5', rowGap: '3' })}>
        {invocation.total_cost === null ? null : (
          <Metric label={t('playground.inspector.cost')} value={formatCost(invocation.total_cost)} />
        )}
        <Metric label={t('playground.inspector.duration')} value={formatDuration(duration)} />
        <Metric label={t('playground.inspector.toolCalls')} value={formatNumber(invocation.tool_calls_used)} />
      </div>

      <section aria-labelledby="playground-process-heading" className={css({ minWidth: '0' })}>
        <h3 id="playground-process-heading" className={css({ margin: '0', marginBlockEnd: '2', textStyle: 'label' })}>
          {t('playground.inspector.process')}
        </h3>
        <div className={css({ borderTopWidth: '1px', borderColor: 'divider' })}>
          <ProcessRow
            key={`release-${invocation.id}`}
            dot={invocation.release_id === null || releaseLoading ? 'idle' : releaseError ? 'error' : 'done'}
            label={t('playground.inspector.release')}
            status={releaseStatus}
          >
            {invocation.release_id === null ? (
              <p className={css({ margin: '0', color: 'text-muted' })}>{t('playground.inspector.notRelease')}</p>
            ) : releaseLoading ? (
              <Spinner size="sm" label={t('common.loading')} />
            ) : releaseError !== undefined && releaseError !== null ? (
              <p role="alert" className={css({ margin: '0', color: 'error-text', overflowWrap: 'anywhere' })}>
                {errorMessage(releaseError)}
              </p>
            ) : release === null ? (
              <Spinner size="sm" label={t('common.loading')} />
            ) : (
              <dl className={css({ display: 'flex', flexDirection: 'column', gap: '2', margin: '0', minWidth: '0' })}>
                <Detail label={t('playground.inspector.releasedAt')}>
                  <TimeText value={release.created_at} />
                </Detail>
                <Detail label={t('playground.inspector.through')}>
                  {t('playground.inspector.throughSeq', { seq: release.through_seq })}
                </Detail>
                <Detail label={t('playground.inspector.inputs')}>
                  {t('playground.inspector.inputCount', { count: release.input_count })}
                </Detail>
              </dl>
            )}
          </ProcessRow>

          <ProcessRow
            key={`agent-${invocation.id}-${invocation.state}`}
            dot={stateDot(invocation.state)}
            label={t('playground.inspector.agentRun')}
            status={stateLabel(invocation.state)}
            defaultOpen={invocation.state === 'failed' || invocation.state === 'aborted'}
          >
            <dl className={css({ display: 'flex', flexDirection: 'column', gap: '2', margin: '0', minWidth: '0' })}>
              <Detail label={t('playground.inspector.started')}>
                <TimeText value={invocation.started_at} />
              </Detail>
              <Detail label={t('playground.inspector.finished')}>
                <TimeText value={invocation.finished_at} />
              </Detail>
              {showReason ? (
                <Detail label={t('playground.inspector.completionReason')}>
                  <TechText>{invocation.completion_reason}</TechText>
                </Detail>
              ) : null}
              {invocation.error_code === null ? null : (
                <Detail label={t('playground.inspector.errorCode')}>
                  <TechText>{invocation.error_code}</TechText>
                </Detail>
              )}
            </dl>
            {canRetry ? (
              <Button
                type="button"
                variant="outline"
                color="secondary"
                size="sm"
                loading={retry.isPending}
                loadingLabel={t('playground.inspector.retrying')}
                onClick={() => {
                  if (invocation.release_id !== null) {
                    retry.mutate(invocation.release_id);
                  }
                }}
              >
                {t('playground.inspector.retry')}
              </Button>
            ) : null}
          </ProcessRow>

          <ProcessRow
            key={`sends-${invocation.id}`}
            dot={sendsFailed ? 'error' : sends.length > 0 ? 'done' : 'idle'}
            label={t('playground.inspector.sends')}
            status={sendsStatus}
          >
            {sendsLoading ? (
              <Spinner size="sm" label={t('common.loading')} />
            ) : sentNothing ? (
              <p className={css({ margin: '0', color: 'text-muted' })}>{t('playground.inspector.noSend')}</p>
            ) : sends.length === 0 ? (
              <p className={css({ margin: '0', color: 'text-muted' })}>{t('playground.inspector.sendNone')}</p>
            ) : (
              <ul className={css({ display: 'flex', flexDirection: 'column', gap: '2' })}>
                {sends.map((send) => (
                  <li
                    key={send.id}
                    className={css({ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: '2' })}
                  >
                    <span>{kindLabel(send.kind)}</span>
                    <StateBadge state={send.state} />
                    {send.message_seq !== null && loadedSeqs.has(send.message_seq) ? (
                      <Button
                        type="button"
                        variant="ghost"
                        color="secondary"
                        size="sm"
                        onClick={() => onJumpToMessage(send.message_seq ?? '')}
                      >
                        {t('playground.timeline.jumpToMessage')}
                      </Button>
                    ) : null}
                  </li>
                ))}
              </ul>
            )}
          </ProcessRow>
        </div>
      </section>
    </div>
  );
}

/** One label/value pair inside a disclosure: stacked, so long timestamps never fight for a column. */
function Detail({ label, children }: { readonly label: string; readonly children: ReactNode }): ReactElement {
  return (
    <div className={css({ display: 'flex', flexDirection: 'column', gap: '0', minWidth: '0' })}>
      <dt className={css({ textStyle: 'small', color: 'text-muted' })}>{label}</dt>
      <dd
        className={css({
          margin: '0',
          minWidth: '0',
          overflowWrap: 'anywhere',
          fontVariantNumeric: 'tabular-nums',
        })}
      >
        {children}
      </dd>
    </div>
  );
}

function Metric({ label, value }: { readonly label: string; readonly value: string }): ReactElement {
  return (
    <div className={css({ display: 'flex', flexDirection: 'column', gap: '0' })}>
      <span className={css({ textStyle: 'small', color: 'text-muted' })}>{label}</span>
      <span className={css({ textStyle: 'body', color: 'text', fontVariantNumeric: 'tabular-nums' })}>
        <TechText>{value}</TechText>
      </span>
    </div>
  );
}

/** Dots are static classes: Panda cannot extract a colour chosen at runtime. */
const DOTS = {
  done: css({ bg: 'action' }),
  error: css({ bg: 'error-solid' }),
  idle: css({ bg: 'border-control' }),
} as const;

function stateDot(state: string): keyof typeof DOTS {
  if (state === 'failed' || state === 'aborted') {
    return 'error';
  }
  if (state === 'queued' || state === 'running' || state === 'completed') {
    return 'done';
  }
  return 'idle';
}

function ProcessRow({
  dot,
  label,
  status,
  defaultOpen = false,
  children,
}: {
  readonly dot: keyof typeof DOTS;
  readonly label: string;
  readonly status: string;
  readonly defaultOpen?: boolean;
  readonly children: ReactNode;
}): ReactElement {
  const [open, setOpen] = useState(defaultOpen);
  return (
    <details
      open={open}
      onToggle={(event) => setOpen(event.currentTarget.open)}
      className={css({ borderBottomWidth: '1px', borderColor: 'divider', _last: { borderBottomWidth: '0' } })}
    >
      <summary
        className={css({
          display: 'flex',
          alignItems: 'center',
          gap: '2',
          paddingBlock: '3',
          cursor: 'pointer',
          listStyle: 'none',
          borderRadius: 'lg',
          '&::-webkit-details-marker': { display: 'none' },
          _hover: { color: 'text-brand' },
          _focusVisible: { outline: '2px solid', outlineColor: 'focus-ring', outlineOffset: '2px' },
        })}
      >
        <span
          aria-hidden="true"
          className={cx(css({ width: '6px', height: '6px', borderRadius: 'full', flexShrink: '0' }), DOTS[dot])}
        />
        <span className={css({ flex: '1', minWidth: '0', textStyle: 'label' })}>{label}</span>
        <span className={css({ flexShrink: '0', textStyle: 'small', color: 'text-muted' })}>{status}</span>
        <ChevronRightIcon size={sizes['icon-sm']} className={disclosureChevronClass} />
      </summary>
      <div
        className={css({
          display: 'flex',
          flexDirection: 'column',
          gap: '2',
          paddingBlockEnd: '3',
          paddingInlineStart: '4',
          minWidth: '0',
          overflowWrap: 'anywhere',
        })}
      >
        {children}
      </div>
    </details>
  );
}
