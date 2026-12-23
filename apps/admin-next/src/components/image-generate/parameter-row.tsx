import { Field } from '@tuuject/koi-react/field';
import { Select } from '@tuuject/koi-react/select';
import { css } from '@tuuject/koi-react/styled-system/css';
import { useTranslation } from 'react-i18next';
import { AppLink } from '@/components/router-links';
import type { ImageModelInfo } from '@/lib/api/images.ts';
import { pixelSizeFor } from '@/lib/image-size.ts';
import type { EffectiveSettings } from './effective-settings.ts';

/** The parameter fields; every one shows what the selected model takes and reports the user's pick. */
export function ParameterRow({
  models,
  settings,
  onModelChange,
  onRatioChange,
  onSizeChange,
  onQualityChange,
  onCountChange,
}: {
  readonly models: readonly ImageModelInfo[];
  readonly settings: EffectiveSettings;
  readonly onModelChange: (value: string) => void;
  readonly onRatioChange: (value: string) => void;
  readonly onSizeChange: (value: string) => void;
  readonly onQualityChange: (value: string) => void;
  readonly onCountChange: (value: number) => void;
}) {
  const { t } = useTranslation();
  const { model, ratios, qualities, sizeControl, sizes, maxOutputs } = settings;
  const { effectiveRatio, effectiveQuality, effectiveSize, effectiveCount } = settings;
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

  return (
    <>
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
              onChange={(event) => onModelChange(event.target.value)}
              options={models.map((entry) => ({ value: entry.id, label: entry.name }))}
            />
          </Field>
          <Field label={t('image.generate.aspectRatio')}>
            <Select
              value={effectiveRatio}
              onChange={(event) => onRatioChange(event.target.value)}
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
                onChange={(event) => onSizeChange(event.target.value)}
                options={sizes.map((value) => ({ value, label: sizeLabel(value) }))}
              />
            </Field>
          )}
          {qualities.length === 1 && qualities[0] === 'auto' ? null : (
            <Field label={t('image.generate.quality')}>
              <Select
                value={effectiveQuality}
                onChange={(event) => onQualityChange(event.target.value)}
                options={qualities.map((value) => ({ value, label: qualityLabel(value) }))}
              />
            </Field>
          )}
          <Field label={t('image.generate.count')}>
            {/* A list, not a typed number: every image is billed, and typing 5 after the 1 already there reads as 15. */}
            <Select
              value={String(effectiveCount)}
              onChange={(event) => onCountChange(Number(event.target.value))}
              options={Array.from({ length: maxOutputs }, (_, index) => String(index + 1)).map((value) => ({
                value,
                label: value,
              }))}
            />
          </Field>
        </div>
      </div>
      {/*
       * Models saved before the limit stopped following the vendor's per-call
       * maximum still carry a 1. The link opens a new tab because leaving would
       * drop the prompt; the limit is re-read when this tab is back in view.
       */}
      {model !== undefined && maxOutputs === 1 ? (
        <p className={css({ margin: '0', textStyle: 'small', color: 'text-muted' })}>
          {t('image.generate.countLimitedToOne')}
          <AppLink to="/image-settings" target="_blank" rel="noreferrer">
            {t('image.generate.countLimitedLink')}
          </AppLink>
        </p>
      ) : null}
    </>
  );
}
