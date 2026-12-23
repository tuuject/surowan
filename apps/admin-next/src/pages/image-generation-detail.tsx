import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useParams } from '@tanstack/react-router';
import { Alert } from '@tuuject/koi-react/alert';
import { Button } from '@tuuject/koi-react/button';
import { Empty } from '@tuuject/koi-react/empty';
import { css } from '@tuuject/koi-react/styled-system/css';
import { Tag } from '@tuuject/koi-react/tag';
import { useTranslation } from 'react-i18next';
import { JsonViewer, KvList, MonoValue, StateBadge, TimeText } from '@/components/business';
import { GalleryPlaceholder } from '@/components/image-gallery/grid.tsx';
import { ImageThumbnail } from '@/components/image-gallery/thumbnail.tsx';
import { EditIcon, RefreshIcon } from '@/components/icons';
import { Panel } from '@/components/layout/panel';
import { ButtonLink } from '@/components/router-links';
import {
  getImageGeneration,
  type ImageGenerationAttemptDetail,
  imageUrl,
  retryImageGeneration,
} from '@/lib/api/images.ts';
import { errorMessage } from '@/lib/errors';
import { toast } from '@/lib/toast.ts';

/** One generation: intent snapshot, per-item attempts, outputs, and error. */

function ReferenceImage({
  asset,
  index,
}: {
  readonly asset: { readonly id: string; readonly name: string };
  readonly index: number;
}) {
  const { t } = useTranslation();
  return (
    <figure className={css({ minWidth: '0', '& > :not(:last-child)': { marginBlockEnd: '2' } })}>
      <a
        href={imageUrl(asset.id)}
        target="_blank"
        rel="noopener noreferrer"
        aria-label={t('image.detail.viewOriginal', { name: asset.name })}
        className={css({
          _focusVisible: {
            outlineColor: 'focus-ring',
            outlineWidth: '2px',
            outlineStyle: 'solid',
            outlineOffset: '2px',
          },
          display: 'block',
          borderRadius: 'xl',
        })}
      >
        <ImageThumbnail
          assetId={asset.id}
          alt={asset.name}
          className={css({
            bg: 'surface-muted',
            aspectRatio: '1',
            width: '100%',
            borderRadius: 'xl',
            objectFit: 'contain',
          })}
          failure={<GalleryPlaceholder>{t('image.detail.imageLoadFailed')}</GalleryPlaceholder>}
        />
      </a>
      <figcaption className={css({ textStyle: 'small', color: 'text-muted', overflowWrap: 'anywhere' })}>
        {index + 1}. {asset.name}
      </figcaption>
    </figure>
  );
}

/** The raw provider exchange of one attempt, present only when payload recording was on. */
function AttemptPayloads({ attempt }: { readonly attempt: ImageGenerationAttemptDetail }) {
  const { t } = useTranslation();
  if (attempt.requestJson === null && attempt.responseJson === null) {
    return null;
  }
  return (
    <div className={css({ display: 'flex', flexDirection: 'column', gap: '2' })}>
      {attempt.requestJson === null ? null : (
        <JsonViewer
          value={attempt.requestJson}
          initiallyCollapsed
          title={t('image.detail.requestPayload')}
          downloadFileName={`image-attempt-${attempt.id}-request.json`}
        />
      )}
      {attempt.responseJson === null ? null : (
        <JsonViewer
          value={attempt.responseJson}
          initiallyCollapsed
          title={t('image.detail.responsePayload')}
          downloadFileName={`image-attempt-${attempt.id}-response.json`}
        />
      )}
    </div>
  );
}

function GenerationDetail({ id }: { readonly id: string }) {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const query = useQuery({
    queryKey: ['image-generation', id],
    queryFn: () => getImageGeneration(id),
    refetchInterval: (latest) => {
      const status = latest.state.data?.status;
      return status === 'queued' || status === 'running' ? 3000 : false;
    },
  });
  const retry = useMutation({
    mutationFn: () => retryImageGeneration(id),
    onSuccess: ({ generation }) => {
      toast.success(t('image.detail.resubmittedToast', { id: generation.id.slice(0, 8) }));
      void queryClient.invalidateQueries({ queryKey: ['image-generation', id] });
      void queryClient.invalidateQueries({ queryKey: ['image-generations'] });
    },
    onError: (error) => {
      toast.error(errorMessage(error));
    },
  });

  if (query.isLoading) {
    return <p className={css({ margin: '0', color: 'text-muted' })}>{t('common.loading')}</p>;
  }
  if (query.data === undefined) {
    return <Empty title={t('image.detail.notFound')} />;
  }
  const record = query.data;
  const settled = record.status !== 'queued' && record.status !== 'running';
  const authored = record.snapshot.authored;
  const outputSize = authored.outputSize === undefined || authored.outputSize === 'auto' ? null : authored.outputSize;
  // The summary names the quality axis the way the form does; ratios and size tiers stay as submitted.
  const qualityNames: Readonly<Record<string, string>> = {
    auto: t('image.settings.enumAuto'),
    low: t('image.settings.enumLow'),
    medium: t('image.settings.enumMedium'),
    high: t('image.settings.enumHigh'),
  };
  const quality = qualityNames[authored.resolution] ?? authored.resolution;

  return (
    <div className={css({ '& > * + *': { marginBlockStart: '6' } })}>
      <div className={css({ display: 'flex', flexWrap: 'wrap', justifyContent: 'flex-end', gap: '2' })}>
        {settled ? (
          <Button
            variant="solid"
            color="secondary"
            iconStart={<RefreshIcon />}
            loading={retry.isPending}
            loadingLabel={t('common.submitting')}
            onClick={() => retry.mutate()}
          >
            {t('common.retry')}
          </Button>
        ) : null}
        <ButtonLink
          to="/image-generate"
          search={{ from: record.id }}
          variant="solid"
          color="primary"
          iconStart={<EditIcon />}
        >
          {t('image.detail.reuse')}
        </ButtonLink>
      </div>
      <div
        className={css({
          display: 'grid',
          gap: '6',
          alignItems: 'start',
          '@media (min-width: 1024px)': { gridTemplateColumns: 'repeat(2, minmax(0, 1fr))' },
        })}
      >
        <Panel title={t('invocations.invocationDetail.summary')}>
          <KvList
            items={[
              { label: t('image.detail.generationId'), value: <MonoValue value={record.id} /> },
              { label: t('image.generations.columnStatus'), value: <StateBadge state={record.status} /> },
              { label: t('image.detail.model'), value: authored.modelId },
              {
                label: outputSize === null ? t('image.detail.ratioQuality') : t('image.detail.ratioSizeQuality'),
                value:
                  outputSize === null
                    ? `${authored.aspectRatio} / ${quality}`
                    : `${authored.aspectRatio} / ${quality} / ${outputSize}`,
              },
              {
                label: t('image.detail.outputCount'),
                value: `${record.outputs.length}/${authored.outputCount}`,
              },
              {
                label: t('image.detail.source'),
                value: (
                  <span className={css({ display: 'flex', flexWrap: 'wrap', columnGap: '2' })}>
                    <span>{record.source}</span>
                    {record.actorName === '' ? null : (
                      <span className={css({ color: 'text-muted' })}>{record.actorName}</span>
                    )}
                  </span>
                ),
              },
              { label: t('image.detail.submitted'), value: <TimeText value={record.createdAt} /> },
              {
                label: t('image.detail.finished'),
                value: record.finishedAt === null ? '—' : <TimeText value={record.finishedAt} />,
              },
              {
                label: t('image.detail.promptAssets'),
                value:
                  record.snapshot.promptAssets.length === 0 ? (
                    '—'
                  ) : (
                    <span className={css({ display: 'flex', flexWrap: 'wrap', gap: '2' })}>
                      {record.snapshot.promptAssets.map((asset) => (
                        <Tag key={asset.id}>{asset.name}</Tag>
                      ))}
                    </span>
                  ),
              },
            ]}
          />
        </Panel>
        {/* A batch that failed in part has both: the reason and the images that were made. */}
        <div className={css({ display: 'flex', flexDirection: 'column', gap: '3', minWidth: '0' })}>
          {record.error === null ? null : (
            <Alert tone="error" title={t('image.detail.errorPrefix', { code: record.error.code })}>
              {record.error.message}
            </Alert>
          )}
          {record.outputs.length === 0 ? null : (
            <div
              className={css({
                display: 'grid',
                gridTemplateColumns: 'repeat(2, minmax(0, 1fr))',
                gap: '3',
                md: { gridTemplateColumns: 'repeat(3, minmax(0, 1fr))' },
              })}
            >
              {record.outputs.map((output) => (
                <a
                  key={output.id}
                  href={imageUrl(output.id)}
                  target="_blank"
                  rel="noreferrer"
                  aria-label={t('image.detail.viewOriginal', { name: output.name })}
                >
                  <ImageThumbnail
                    assetId={output.id}
                    failure={<GalleryPlaceholder>{t('image.detail.imageLoadFailed')}</GalleryPlaceholder>}
                    alt={output.name}
                    className={css({
                      display: 'block',
                      bg: 'surface-muted',
                      aspectRatio: '1',
                      width: '100%',
                      borderRadius: 'xl',
                      objectFit: 'cover',
                    })}
                  />
                </a>
              ))}
            </div>
          )}
        </div>
      </div>
      <section
        aria-labelledby="reference-images-title"
        className={css({ display: 'flex', flexDirection: 'column', gap: '3' })}
      >
        <div className={css({ display: 'flex', flexDirection: 'column', gap: '1' })}>
          <h2 id="reference-images-title" className={css({ margin: '0', textStyle: 'heading-2' })}>
            {t('image.detail.referenceImages')}
          </h2>
          {record.snapshot.imageAssets.length === 0 ? null : (
            <p className={css({ margin: '0', color: 'text-muted' })}>{t('image.detail.orderingHint')}</p>
          )}
        </div>
        {record.snapshot.imageAssets.length === 0 ? (
          <p className={css({ margin: '0', color: 'text-muted' })}>{t('image.detail.noReferenceImages')}</p>
        ) : (
          <div
            className={css({
              display: 'grid',
              gridTemplateColumns: 'repeat(2, minmax(0, 1fr))',
              gap: '3',
              md: { gridTemplateColumns: 'repeat(3, minmax(0, 1fr))' },
              '@media (min-width: 1280px)': { gridTemplateColumns: 'repeat(4, minmax(0, 1fr))' },
            })}
          >
            {record.snapshot.imageAssets.map((asset, index) => (
              <ReferenceImage key={asset.id} asset={asset} index={index} />
            ))}
          </div>
        )}
      </section>
      <Panel
        title={t('image.detail.attemptsTitle')}
        description={
          record.attempts.length > 0 &&
          record.attempts.every((attempt) => attempt.requestJson === null && attempt.responseJson === null)
            ? t('image.detail.payloadsHint')
            : undefined
        }
      >
        {record.attempts.length === 0 ? (
          <p className={css({ margin: '0', color: 'text-muted' })}>{t('image.detail.noAttempts')}</p>
        ) : (
          <ul className={css({ '& > :not(:last-child)': { borderBottomWidth: '1px', borderColor: 'divider' } })}>
            {record.attempts.map((attempt) => (
              <li
                key={attempt.id}
                className={css({ paddingBlock: '3', '& > :not(:last-child)': { marginBlockEnd: '2' } })}
              >
                <div
                  className={css({
                    display: 'flex',
                    flexWrap: 'wrap',
                    alignItems: 'center',
                    columnGap: '4',
                    rowGap: '1',
                  })}
                >
                  <StateBadge state={attempt.status} />
                  <span>{t('image.detail.attemptRound', { round: attempt.round, item: attempt.itemIndex })}</span>
                  {attempt.providerRequestId !== null && <MonoValue value={attempt.providerRequestId} />}
                  {attempt.usage !== null &&
                    Object.entries(attempt.usage).map(([key, value]) => (
                      <span key={key} className={css({ color: 'text-muted' })}>{`${key} ${value}`}</span>
                    ))}
                  {attempt.error !== null && (
                    <span className={css({ color: 'error-text' })}>{attempt.error.message}</span>
                  )}
                  {attempt.finishedAt !== null && (
                    <span className={css({ color: 'text-muted' })}>
                      <TimeText value={attempt.finishedAt} />
                    </span>
                  )}
                </div>
                <AttemptPayloads attempt={attempt} />
              </li>
            ))}
          </ul>
        )}
      </Panel>
      <Panel title={t('image.detail.finalPromptLabel')}>
        <pre
          className={css({
            margin: '0',
            padding: '4',
            borderRadius: 'xl',
            bg: 'surface-muted',
            fontFamily: 'mono',
            whiteSpace: 'pre-wrap',
            overflowWrap: 'anywhere',
          })}
        >
          {record.snapshot.finalPrompt}
        </pre>
      </Panel>
    </div>
  );
}

export default function ImageGenerationDetailPage() {
  const { generationId } = useParams({ from: '/image-generations_/$generationId' });
  return <GenerationDetail id={generationId} />;
}
