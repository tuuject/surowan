import { Alert } from '@tuuject/koi-react/alert';
import { Button } from '@tuuject/koi-react/button';
import { css } from '@tuuject/koi-react/styled-system/css';
import { useTranslation } from 'react-i18next';
import type { AdjustedField } from './reuse-seed.ts';

/** Set when the generation to reuse could not be loaded: the form is blank and offers a retry. */
export interface ReuseSourceError {
  readonly retrying: boolean;
  readonly retry: () => void;
}

/** What a reuse can get wrong: the generation did not load, or some of its settings are no longer available. */
export function ReuseNotices({
  sourceError,
  adjusted,
}: {
  readonly sourceError: ReuseSourceError | null;
  readonly adjusted: readonly AdjustedField[];
}) {
  const { t, i18n } = useTranslation();
  const fieldLabels = {
    model: t('image.generate.model'),
    aspectRatio: t('image.generate.aspectRatio'),
    size: t('image.generate.size'),
    quality: t('image.generate.quality'),
    count: t('image.generate.count'),
  } as const;
  const adjustedNames = new Intl.ListFormat(i18n.language, { style: 'narrow', type: 'conjunction' }).format(
    adjusted.map((field) => fieldLabels[field]),
  );
  return (
    <>
      {sourceError === null ? null : (
        <div className={css({ marginBlockEnd: '6' })}>
          <Alert
            tone="error"
            action={
              <Button
                size="sm"
                variant="ghost"
                color="secondary"
                loading={sourceError.retrying}
                loadingLabel={t('common.loading')}
                onClick={sourceError.retry}
              >
                {t('common.retry')}
              </Button>
            }
          >
            {t('image.generate.reuseFailed')}
          </Alert>
        </div>
      )}
      {adjusted.length === 0 ? null : (
        <div className={css({ marginBlockEnd: '6' })}>
          <Alert tone="warning">{t('image.generate.reuseAdjusted', { fields: adjustedNames })}</Alert>
        </div>
      )}
    </>
  );
}
