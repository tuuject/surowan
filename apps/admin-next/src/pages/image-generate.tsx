import { useMutation, useQueries, useQuery, useQueryClient } from '@tanstack/react-query';
import { useSearch } from '@tanstack/react-router';
import { Alert } from '@tuuject/koi-react/alert';
import { Button } from '@tuuject/koi-react/button';
import { Card } from '@tuuject/koi-react/card';
import { Field } from '@tuuject/koi-react/field';
import { PlusIcon } from '@tuuject/koi-react/icons';
import { css } from '@tuuject/koi-react/styled-system/css';
import { Tag } from '@tuuject/koi-react/tag';
import { useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { ListPageHeader } from '@/components/business';
import { effectiveSettings } from '@/components/image-generate/effective-settings.ts';
import { ParameterRow } from '@/components/image-generate/parameter-row.tsx';
import { referencedIds, refToken, removeRefTokens } from '@/components/image-generate/prompt-refs.ts';
import { refChips } from '@/components/image-generate/ref-chips.tsx';
import { ReferencePicker } from '@/components/image-generate/reference-picker.tsx';
import { type PromptRefEntry, ReferencedPrompts } from '@/components/image-generate/referenced-prompts.tsx';
import { type ImageRefEntry, ReferencedStrip } from '@/components/image-generate/referenced-strip.tsx';
import { ReuseNotices, type ReuseSourceError } from '@/components/image-generate/reuse-notices.tsx';
import { adjustedFields, BLANK_SEED, type FormSeed, seedFrom } from '@/components/image-generate/reuse-seed.ts';
import { RunOutputs } from '@/components/image-generate/run-outputs.tsx';
import { MarkdownInput, type MarkdownInsertHandle } from '@/components/prompts/markdown-input';
import { AppLink } from '@/components/router-links';
import type { ImageGenerationRecord } from '@/lib/api/images.ts';
import {
  getImageAsset,
  getImageGeneration,
  getImagePrompt,
  getImageStatus,
  listImagePrompts,
  resolveImageGeneration,
  submitImageGeneration,
} from '@/lib/api/images.ts';
import { errorMessage } from '@/lib/errors';
import { createSubmitGate } from '@/lib/submit-gate.ts';
import { toast } from '@/lib/toast.ts';

/**
 * The image workspace: compose a generation from prompt and reference
 * assets, preview the resolved snapshot without paying, submit, and watch the
 * outputs land. The prompt text is the single source of truth for every
 * reference — picking a prompt or an image asset inserts its token at the caret,
 * the editor draws each token as a chip in place, and the strips under the field
 * mirror what the text references. Every parameter is checked against the
 * selected model's capabilities, so the form only offers what the model takes.
 */

/**
 * `?from=<generation id>` reuses an earlier generation. Without it the blank
 * form mounts and no query runs.
 */
export default function ImageGeneratePage() {
  const { from } = useSearch({ from: '/image-generate' });
  if (from === undefined) {
    return <ImageGenerateForm key="blank" seed={BLANK_SEED} seeded={false} sourceError={null} />;
  }
  return <ReuseLoader key={from} from={from} />;
}

/**
 * Waits for the generation, then mounts the form once with its values. The form
 * is keyed by whether it was seeded, so a retry that succeeds replaces the blank
 * form, and nothing else ever re-seeds: the seed read never refetches behind the
 * user's edits.
 */
function ReuseLoader({ from }: { readonly from: string }) {
  const { t } = useTranslation();
  const source = useQuery({
    queryKey: ['image-generation', from],
    queryFn: () => getImageGeneration(from),
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
  });
  if (source.isPending) {
    return (
      <div>
        <ListPageHeader title={t('image.generate.title')} />
        <p className={css({ margin: '0', color: 'text-muted' })}>{t('common.loading')}</p>
      </div>
    );
  }
  if (source.data === undefined) {
    return (
      <ImageGenerateForm
        key={`${from}:blank`}
        seed={BLANK_SEED}
        seeded={false}
        sourceError={{ retrying: source.isFetching, retry: () => void source.refetch() }}
      />
    );
  }
  return <ImageGenerateForm key={`${from}:seeded`} seed={seedFrom(source.data)} seeded sourceError={null} />;
}

function ImageGenerateForm({
  seed,
  seeded,
  sourceError,
}: {
  readonly seed: FormSeed;
  /** The seed came from an earlier generation, so settings the models cannot take are worth naming. */
  readonly seeded: boolean;
  /** Set when the generation to reuse could not be loaded: the form is blank and offers a retry. */
  readonly sourceError: ReuseSourceError | null;
}) {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const insertRef = useRef<MarkdownInsertHandle | null>(null);
  const [prompt, setPrompt] = useState(seed.prompt);
  const [modelId, setModelId] = useState(seed.modelId);
  const [aspectRatio, setAspectRatio] = useState(seed.aspectRatio);
  const [quality, setQuality] = useState(seed.quality);
  const [outputSize, setOutputSize] = useState(seed.outputSize);
  const [outputCount, setOutputCount] = useState(seed.outputCount);
  const [resolved, setResolved] = useState<string | null>(null);
  const [pending, setPending] = useState<ImageGenerationRecord | null>(null);

  const status = useQuery({
    queryKey: ['image-status'],
    queryFn: getImageStatus,
    staleTime: 10_000,
    // The count hint sends the user to the settings in another tab; what they saved there applies on return.
    refetchOnWindowFocus: 'always',
  });
  const prompts = useQuery({
    queryKey: ['image-prompts-picker'],
    queryFn: () => listImagePrompts({ limit: 50 }),
  });

  const models = status.data?.models ?? [];
  const settings = effectiveSettings(models, { modelId, aspectRatio, quality, outputSize, outputCount });
  const { model, effectiveRatio, effectiveQuality, effectiveSize, effectiveCount } = settings;

  // The strips and the editor's chips share these lookups: one query per referenced asset.
  const imageIds = referencedIds(prompt, 'image');
  const imageQueries = useQueries({
    queries: imageIds.map((id) => ({
      queryKey: ['image-asset', id],
      queryFn: () => getImageAsset(id),
      retry: false,
      staleTime: 30_000,
    })),
  });
  const promptIds = referencedIds(prompt, 'prompt');
  const promptQueries = useQueries({
    queries: promptIds.map((id) => ({
      queryKey: ['image-prompt', id],
      queryFn: () => getImagePrompt(id),
      retry: false,
      staleTime: 30_000,
    })),
  });

  const resolvePreview = useMutation({
    mutationFn: () =>
      resolveImageGeneration({
        prompt,
        model_id: model?.id,
        aspect_ratio: effectiveRatio,
        resolution: effectiveQuality,
        output_size: effectiveSize,
        output_count: effectiveCount,
      }),
    onSuccess: (snapshot) => {
      const record = snapshot as { resolvedPrompt?: string; finalPrompt?: string };
      setResolved(record.finalPrompt ?? record.resolvedPrompt ?? JSON.stringify(snapshot));
    },
    onError: (error) => {
      toast.error(errorMessage(error));
    },
  });

  // Every submission is billed, so one gesture may only ever start one.
  const [submitGate] = useState(createSubmitGate);
  const submit = useMutation({
    mutationFn: () =>
      submitImageGeneration({
        prompt,
        model_id: model?.id,
        aspect_ratio: effectiveRatio,
        resolution: effectiveQuality,
        output_size: effectiveSize,
        output_count: effectiveCount,
        idempotency_key: `admin-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
      }),
    onSuccess: ({ generation, replayed }) => {
      toast.success(replayed ? t('image.generate.replayedToast') : t('image.generate.submittedToast'));
      setPending(generation);
      queryClient.invalidateQueries({ queryKey: ['image-generations'] });
    },
    onError: (error) => {
      toast.error(errorMessage(error));
    },
    onSettled: (_data, error) => submitGate.settle(error === null),
  });

  if (status.data !== undefined && !status.data.enabled) {
    return (
      <div>
        <ListPageHeader title={t('image.generate.title')} />
        <Alert tone="info">
          {t('image.generate.disabledIntro')}
          <AppLink to="/image-settings">{t('image.generate.disabledLink')}</AppLink>
        </Alert>
      </div>
    );
  }

  const loadingLabel = t('image.generate.referencedLoading');
  const missingLabel = t('image.generate.referencedMissing');
  const imageEntries: readonly ImageRefEntry[] = imageIds.map((id, index) => {
    const result = imageQueries[index];
    return { id, ordinal: index + 1, name: result?.data?.name, missing: result?.isError === true };
  });
  const promptEntries: readonly PromptRefEntry[] = promptIds.map((id, index) => {
    const result = promptQueries[index];
    const listed = prompts.data?.items.find((item) => item.id === id);
    return {
      id,
      name: result?.data?.name ?? listed?.name,
      body: result?.data?.body,
      missing: result?.isError === true,
    };
  });

  // Chip labels: the prompt list already knows every asset the picker lists; a
  // referenced id it lacks resolves through the strip's per-id query, and an id
  // with neither shows why it has no name.
  const promptNames = new Map<string, string>();
  for (const item of prompts.data?.items ?? []) {
    promptNames.set(item.id, item.name);
  }
  for (const entry of promptEntries) {
    if (!promptNames.has(entry.id)) {
      promptNames.set(entry.id, entry.missing ? missingLabel : (entry.name ?? loadingLabel));
    }
  }
  const imageNames = new Map<string, string>();
  for (const entry of imageEntries) {
    imageNames.set(entry.id, entry.missing ? missingLabel : (entry.name ?? loadingLabel));
  }
  const chipExtensions = refChips({
    names: { prompt: promptNames, image: imageNames },
    loading: loadingLabel,
    label: (chip) =>
      chip.kind === 'prompt'
        ? t('image.generate.chipPrompt', { name: chip.name })
        : t('image.generate.chipImage', { ordinal: chip.ordinal, name: chip.name }),
  });

  /** Picks land at the caret; without one they append at the end. */
  const insertImageRef = (asset: { readonly id: string }) => {
    insertRef.current?.insertAtCursor(refToken('image', asset.id));
  };
  const insertPromptRef = (asset: { readonly id: string }) => {
    insertRef.current?.insertAtCursor(refToken('prompt', asset.id));
  };

  const blank = prompt.trim() === '';
  // Only a seeded form with the model list in hand can tell what the models cannot take.
  const adjusted =
    seeded && status.data !== undefined && model !== undefined
      ? adjustedFields(
          seed,
          { modelId, aspectRatio, quality, outputSize, outputCount },
          {
            modelId: model.id,
            aspectRatio: effectiveRatio,
            quality: effectiveQuality,
            outputSize: effectiveSize,
            outputCount: effectiveCount,
          },
        )
      : [];

  return (
    <div>
      <ListPageHeader title={t('image.generate.title')} />
      <ReuseNotices sourceError={sourceError} adjusted={adjusted} />
      {/* The form and this run's outputs stack vertically at every width. */}
      <div className={css({ display: 'grid', gap: '6' })}>
        <Card>
          <div className={css({ display: 'flex', flexDirection: 'column', gap: '4' })}>
            <Field label={t('image.generate.promptLabel')}>
              <MarkdownInput
                value={prompt}
                onChange={setPrompt}
                insertRef={insertRef}
                extensions={chipExtensions}
                placeholder={t('image.generate.promptPlaceholder')}
              />
            </Field>
            <ReferencedStrip
              entries={imageEntries}
              onRemove={(id) => setPrompt((current) => removeRefTokens(current, 'image', id))}
            />
            <ReferencedPrompts
              entries={promptEntries}
              onRemove={(id) => setPrompt((current) => removeRefTokens(current, 'prompt', id))}
            />
            {/* A container query measures an ancestor, never the element that declares it, so the grid needs a wrapper. */}
            <div className={css({ containerType: 'inline-size' })}>
              <div
                className={css({
                  display: 'grid',
                  alignItems: 'start',
                  gap: '4',
                  '@container (min-width: 720px)': { gridTemplateColumns: 'repeat(2, minmax(0, 1fr))' },
                })}
              >
                <ReferencePicker onPick={insertImageRef} />
                <div className={css({ display: 'flex', flexDirection: 'column', gap: '2' })}>
                  <h3 className={css({ margin: '0', textStyle: 'label' })}>{t('image.generate.promptAssets')}</h3>
                  <div
                    className={css({
                      display: 'flex',
                      maxHeight: '160px',
                      flexWrap: 'wrap',
                      gap: '2',
                      overflowY: 'auto',
                    })}
                  >
                    {prompts.data?.items.map((entry) => (
                      <Tag key={entry.id} icon={<PlusIcon />} onSelectedChange={() => insertPromptRef(entry)}>
                        {entry.name}
                      </Tag>
                    ))}
                  </div>
                </div>
              </div>
            </div>
            <ParameterRow
              models={models}
              settings={settings}
              onModelChange={setModelId}
              onRatioChange={setAspectRatio}
              onSizeChange={setOutputSize}
              onQualityChange={setQuality}
              onCountChange={setOutputCount}
            />
            {resolved !== null && (
              <div className={css({ display: 'flex', flexDirection: 'column', gap: '2' })}>
                <h3 className={css({ margin: '0', textStyle: 'label' })}>{t('image.generate.resolvedPromptLabel')}</h3>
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
                  {resolved}
                </pre>
              </div>
            )}
            <div className={css({ display: 'flex', flexWrap: 'wrap', justifyContent: 'flex-end', gap: '2' })}>
              <Button
                variant="outline"
                color="secondary"
                loading={resolvePreview.isPending}
                loadingLabel={t('image.generate.resolving')}
                disabled={blank}
                onClick={() => resolvePreview.mutate()}
              >
                {t('image.generate.resolvePreview')}
              </Button>
              <Button
                loading={submit.isPending}
                loadingLabel={t('common.submitting')}
                disabled={blank}
                onClick={(event) => {
                  if (submitGate.enter(event.timeStamp)) {
                    submit.mutate();
                  }
                }}
              >
                {t('image.generate.generate')}
              </Button>
            </div>
          </div>
        </Card>
        <Card
          title={t('image.generate.outputsTitle')}
          {...(pending === null
            ? {}
            : {
                footer: (
                  <AppLink to="/image-generations/$generationId" params={{ generationId: pending.id }}>
                    {t('image.generate.auditDetail')}
                  </AppLink>
                ),
              })}
        >
          {pending === null ? (
            <p className={css({ margin: '0', color: 'text-muted' })}>{t('image.generate.outputsPlaceholder')}</p>
          ) : (
            <RunOutputs key={pending.id} submitted={pending} />
          )}
        </Card>
      </div>
    </div>
  );
}
