import { Alert } from '@tuuject/koi-react/alert';
import { Button, IconButton } from '@tuuject/koi-react/button';
import { Empty } from '@tuuject/koi-react/empty';
import { ChevronDownIcon, ChevronUpIcon } from '@tuuject/koi-react/icons';
import { Select } from '@tuuject/koi-react/select';
import { Spinner } from '@tuuject/koi-react/spinner';
import { css } from '@tuuject/koi-react/styled-system/css';
import type { ReactElement } from 'react';
import { useTranslation } from 'react-i18next';
import { StateBadge, TechText } from '@/components/business';
import { PulseIcon } from '@/components/icons';
import { AppLink } from '@/components/router-links';
import { ApiError } from '@/lib/api/core.ts';
import type { PlaygroundInvocation, PlaygroundReleaseDetail, PlaygroundSend } from '@/lib/api/playground.ts';
import { errorMessage } from '@/lib/errors';
import { stateLabel } from '@/lib/format';
import { formatClock } from './shared.tsx';
import { RunDetails } from './run-details.tsx';

interface InspectorProps {
  readonly roomId: string;
  readonly runs: readonly PlaygroundInvocation[];
  readonly runsTotal: number;
  readonly runOffset: number;
  readonly runLimit: number;
  readonly runsError: unknown;
  readonly selectedRunId: string | null;
  readonly pinned: boolean;
  readonly invocation: PlaygroundInvocation | null;
  readonly sends: readonly PlaygroundSend[];
  readonly sendsLoading: boolean;
  readonly loading: boolean;
  readonly error: unknown;
  readonly release: PlaygroundReleaseDetail['release'] | null;
  readonly releaseLoading: boolean;
  readonly releaseError: unknown;
  readonly loadedSeqs: ReadonlySet<string>;
  readonly onSelectRun: (runId: string) => void;
  readonly onRunOffsetChange: (offset: number) => void;
  readonly onClearPin: () => void;
  readonly onJumpToMessage: (seq: string) => void;
}

/** The run inspector: picker, metrics, the release → run → sends chain, and the audit link. */
export function Inspector({
  roomId,
  runs,
  runsTotal,
  runOffset,
  runLimit,
  runsError,
  selectedRunId,
  pinned,
  invocation,
  sends,
  sendsLoading,
  loading,
  error,
  release,
  releaseLoading,
  releaseError,
  loadedSeqs,
  onSelectRun,
  onRunOffsetChange,
  onClearPin,
  onJumpToMessage,
}: InspectorProps): ReactElement {
  const { t } = useTranslation();
  const options = runs.map((run) => ({
    value: run.id,
    label: t('playground.inspector.runOption', {
      id: run.id,
      state: stateLabel(run.state),
      time: formatClock(run.created_at),
    }),
  }));
  // A deep link may name a run outside the current picker page; keep it pickable.
  if (selectedRunId !== null && !runs.some((run) => run.id === selectedRunId) && invocation !== null) {
    options.unshift({
      value: invocation.id,
      label: t('playground.inspector.runOption', {
        id: invocation.id,
        state: stateLabel(invocation.state),
        time: formatClock(invocation.created_at),
      }),
    });
  }
  const paged = runsTotal > runLimit;
  const notFound = error instanceof ApiError && error.status === 404;

  return (
    <div className={css({ display: 'flex', flexDirection: 'column', height: '100%', minHeight: '0' })}>
      <div
        className={css({
          display: 'flex',
          flexDirection: 'column',
          gap: '2',
          flexShrink: '0',
          paddingInline: '4',
          paddingBlockStart: '4',
          paddingBlockEnd: '3',
        })}
      >
        <h2 className={css({ margin: '0', textStyle: 'heading-3', color: 'text' })}>
          {t('playground.inspector.heading')}
        </h2>
        <div className={css({ display: 'flex', alignItems: 'center', gap: '2' })}>
          <div className={css({ flex: '1', minWidth: '0' })}>
            {options.length > 0 ? (
              <Select
                aria-label={t('playground.inspector.pickRun')}
                value={selectedRunId ?? ''}
                onChange={(event) => onSelectRun(event.target.value)}
              >
                {options.map((option) => (
                  <option key={option.value} value={option.value}>
                    {option.label}
                  </option>
                ))}
              </Select>
            ) : null}
          </div>
          {paged ? (
            <>
              <IconButton
                label={t('playground.inspector.newer')}
                icon={<ChevronUpIcon />}
                variant="ghost"
                color="secondary"
                disabled={runOffset === 0}
                onClick={() => onRunOffsetChange(Math.max(0, runOffset - runLimit))}
              />
              <IconButton
                label={t('playground.inspector.older')}
                icon={<ChevronDownIcon />}
                variant="ghost"
                color="secondary"
                disabled={runOffset + runLimit >= runsTotal}
                onClick={() => onRunOffsetChange(runOffset + runLimit)}
              />
            </>
          ) : null}
        </div>
        {invocation === null && !pinned ? null : (
          <div className={css({ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: '2' })}>
            {invocation === null ? null : <StateBadge state={invocation.state} />}
            {invocation === null || invocation.retry_of_invocation_id === null ? null : (
              <span className={css({ textStyle: 'small', color: 'text-muted' })}>
                {t('playground.inspector.retryOf')} <TechText>#{invocation.retry_of_invocation_id}</TechText>
              </span>
            )}
            {pinned && !notFound ? (
              <Button
                type="button"
                variant="ghost"
                color="secondary"
                className={css({ marginInlineStart: 'auto' })}
                onClick={onClearPin}
              >
                {t('playground.inspector.latest')}
              </Button>
            ) : null}
          </div>
        )}
      </div>

      <div
        className={css({
          flex: '1 1 auto',
          minHeight: '0',
          overflowY: 'auto',
          display: 'flex',
          flexDirection: 'column',
          gap: '5',
          paddingInline: '4',
          paddingBlockEnd: '4',
        })}
      >
        {runsError === undefined || runsError === null ? null : (
          <Alert tone="error" title={t('playground.inspector.loadFailed')}>
            {errorMessage(runsError)}
          </Alert>
        )}

        {selectedRunId === null ? (
          <Empty icon={<PulseIcon />} title={t('playground.inspector.empty')} />
        ) : notFound ? (
          <Empty
            icon={<PulseIcon />}
            title={t('playground.inspector.notFound')}
            action={
              <Button type="button" variant="outline" color="secondary" onClick={onClearPin}>
                {t('playground.inspector.latest')}
              </Button>
            }
          />
        ) : error !== undefined && error !== null ? (
          <Alert tone="error" title={t('playground.inspector.loadFailed')}>
            {errorMessage(error)}
          </Alert>
        ) : invocation === null ? (
          <Spinner label={t('common.loading')} />
        ) : (
          <RunDetails
            roomId={roomId}
            invocation={invocation}
            sends={sends}
            sendsLoading={sendsLoading}
            release={release}
            releaseLoading={releaseLoading}
            releaseError={releaseError}
            loadedSeqs={loadedSeqs}
            onSelectRun={onSelectRun}
            onJumpToMessage={onJumpToMessage}
          />
        )}
        {loading && selectedRunId !== null && invocation !== null ? (
          <span className={css({ display: 'flex', justifyContent: 'center' })}>
            <Spinner size="sm" label={t('common.loading')} />
          </span>
        ) : null}
      </div>

      {invocation === null ? null : (
        <div className={css({ flexShrink: '0', borderTopWidth: '1px', borderColor: 'divider', padding: '3' })}>
          <AppLink to="/invocations/$invocationId" params={{ invocationId: invocation.id }}>
            {t('playground.inspector.openAudit')}
          </AppLink>
        </div>
      )}
    </div>
  );
}
