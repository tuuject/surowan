import { useMutation, useQueries, useQuery, useQueryClient } from '@tanstack/react-query';
import { Alert } from '@tuuject/koi-react/alert';
import { Button } from '@tuuject/koi-react/button';
import { Card } from '@tuuject/koi-react/card';
import { Field } from '@tuuject/koi-react/field';
import { PlusIcon } from '@tuuject/koi-react/icons';
import { Input } from '@tuuject/koi-react/input';
import { Select } from '@tuuject/koi-react/select';
import { css } from '@tuuject/koi-react/styled-system/css';
import { Tag } from '@tuuject/koi-react/tag';
import { useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { ListPageHeader } from '@/components/business';
import { referencedIds, refToken, removeRefTokens } from '@/components/image-generate/prompt-refs.ts';
import { refChips } from '@/components/image-generate/ref-chips.tsx';
import { ReferencePicker } from '@/components/image-generate/reference-picker.tsx';
import { type PromptRefEntry, ReferencedPrompts } from '@/components/image-generate/referenced-prompts.tsx';
import { type ImageRefEntry, ReferencedStrip } from '@/components/image-generate/referenced-strip.tsx';
import { ImageThumbnail } from '@/components/image-gallery/thumbnail.tsx';
import { MarkdownInput, type MarkdownInsertHandle } from '@/components/prompts/markdown-input';
import { AppLink } from '@/components/router-links';
import type { ImageGenerationRecord } from '@/lib/api/images.ts';
import {
  getImageAsset,
  getImagePrompt,
  getImageStatus,
  imageUrl,
  listImagePrompts,
  resolveImageGeneration,
  submitImageGeneration,
} from '@/lib/api/images.ts';
import { errorMessage } from '@/lib/errors';
import { pixelSizeFor } from '@/lib/image-size.ts';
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
 * The value the form must show for one capability list: the stored choice when
 * the model lists it, else `auto` when it does, else the model's first option.
 * A model may list no `auto` at all, and submitting an unlisted value fails
 * server-side ("模型不支持画面比例 auto").
 */
function effectiveOption(options: readonly string[], stored: string): string {
  if (options.includes(stored)) {
    return stored;
  }
  return options.includes('auto') ? 'auto' : (options[0] ?? 'auto');
}

function OutputGrid({ generation }: { readonly generation: ImageGenerationRecord }) {
  if (generation.outputs.length === 0) {
    return null;
  }
  return (
    <div
      className={css({
        display: 'grid',
        gap: '2',
        gridTemplateColumns: 'repeat(2, minmax(0, 1fr))',
        md: { gridTemplateColumns: 'repeat(3, minmax(0, 1fr))' },
      })}
    >
      {generation.outputs.map((output) => (
        <a
          key={output.id}
          href={imageUrl(output.id)}
          target="_blank"
          rel="noreferrer"
          className={css({ display: 'block' })}
        >
          <ImageThumbnail
            assetId={output.id}
            alt={output.name}
            className={css({
              bg: 'surface-muted',
              aspectRatio: '1',
              width: '100%',
              borderRadius: 'xl',
              objectFit: 'cover',
            })}
          />
          <div className={css({ textStyle: 'small', color: 'text-muted', marginBlockStart: '1', truncate: true })}>
            {output.name}
          </div>
        </a>
      ))}
    </div>
  );
}

export default function ImageGeneratePage() {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const insertRef = useRef<MarkdownInsertHandle | null>(null);
  const [prompt, setPrompt] = useState('');
  const [modelId, setModelId] = useState('');
  const [aspectRatio, setAspectRatio] = useState('auto');
  const [quality, setQuality] = useState('auto');
  const [outputSize, setOutputSize] = useState('auto');
  const [outputCount, setOutputCount] = useState(1);
  const [resolved, setResolved] = useState<string | null>(null);
  const [pending, setPending] = useState<ImageGenerationRecord | null>(null);

  const status = useQuery({ queryKey: ['image-status'], queryFn: getImageStatus, staleTime: 10_000 });
  const prompts = useQuery({
    queryKey: ['image-prompts-picker'],
    queryFn: () => listImagePrompts({ limit: 50 }),
  });

  // The model is the selected id, else the first configured one, so capabilities are always known.
  const models = status.data?.models ?? [];
  const model = models.find((entry) => entry.id === modelId) ?? models[0];
  const capabilities = model?.capabilities;
  const ratios = capabilities?.aspectRatios ?? ['auto'];
  const qualities = capabilities?.resolutionClasses ?? ['auto'];
  const sizeControl = capabilities?.sizeControl ?? 'none';
  const sizes = sizeControl === 'none' ? [] : (capabilities?.outputSizes ?? ['auto']);
  const maxOutputs = Math.max(1, capabilities?.maxOutputs ?? 1);
  // Everything the form offers is narrowed by the model above: a stored value it
  // cannot take falls back to `auto`, or to the model's first option if it lists
  // no `auto` (the count is clamped).
  const effectiveRatio = effectiveOption(ratios, aspectRatio);
  const effectiveQuality = effectiveOption(qualities, quality);
  const effectiveSize = effectiveOption(sizes, outputSize);
  const effectiveCount = Math.min(maxOutputs, Math.max(1, outputCount));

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

  const qualityNames: Readonly<Record<string, string>> = {
    auto: t('image.settings.enumAuto'),
    low: t('image.settings.enumLow'),
    medium: t('image.settings.enumMedium'),
    high: t('image.settings.enumHigh'),
  };
  const qualityLabel = (value: string): string => qualityNames[value] ?? value;
  const sizeLabel = (value: string): string => {
    if (value === 'auto') {
      return t('image.settings.enumAuto');
    }
    const pixels = sizeControl === 'pixels' ? pixelSizeFor(value, effectiveRatio) : null;
    if (pixels === null) {
      return value;
    }
    return t('image.generate.sizeWithPixels', { size: value, width: pixels.width, height: pixels.height });
  };
  const blank = prompt.trim() === '';

  return (
    <div>
      <ListPageHeader title={t('image.generate.title')} />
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
            {/* The same wrapper rule, for the parameter row: the fields share one height whether three, four or five show. */}
            <div className={css({ containerType: 'inline-size' })}>
              <div
                className={css({
                  display: 'grid',
                  alignItems: 'end',
                  gap: '4',
                  gridTemplateColumns: 'repeat(auto-fit, minmax(140px, 1fr))',
                })}
              >
                <Field label={t('image.generate.model')}>
                  <Select
                    value={model?.id ?? ''}
                    onChange={(event) => setModelId(event.target.value)}
                    options={models.map((entry) => ({ value: entry.id, label: entry.name }))}
                  />
                </Field>
                <Field label={t('image.generate.aspectRatio')}>
                  <Select
                    value={effectiveRatio}
                    onChange={(event) => setAspectRatio(event.target.value)}
                    options={ratios.map((value) => ({
                      value,
                      label: value === 'auto' ? t('image.settings.enumAuto') : value,
                    }))}
                  />
                </Field>
                {sizes.length === 0 ? null : (
                  <Field label={t('image.generate.size')}>
                    <Select
                      value={effectiveSize}
                      onChange={(event) => setOutputSize(event.target.value)}
                      options={sizes.map((value) => ({ value, label: sizeLabel(value) }))}
                    />
                  </Field>
                )}
                {qualities.length === 1 && qualities[0] === 'auto' ? null : (
                  <Field label={t('image.generate.quality')}>
                    <Select
                      value={effectiveQuality}
                      onChange={(event) => setQuality(event.target.value)}
                      options={qualities.map((value) => ({ value, label: qualityLabel(value) }))}
                    />
                  </Field>
                )}
                <Field label={t('image.generate.count')}>
                  <Input
                    type="number"
                    min={1}
                    max={maxOutputs}
                    value={effectiveCount}
                    onChange={(event) =>
                      setOutputCount(Math.min(maxOutputs, Math.max(1, Number(event.target.value) || 1)))
                    }
                    dir="ltr"
                  />
                </Field>
              </div>
            </div>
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
                onClick={() => submit.mutate()}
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
            <OutputGrid generation={pending} />
          )}
        </Card>
      </div>
    </div>
  );
}
