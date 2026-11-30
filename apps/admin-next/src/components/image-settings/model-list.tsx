import { Alert } from '@tuuject/koi-react/alert';
import { Button } from '@tuuject/koi-react/button';
import { ErrorIcon, WarningIcon } from '@tuuject/koi-react/icons';
import { css } from '@tuuject/koi-react/styled-system/css';
import { Textarea } from '@tuuject/koi-react/textarea';
import { sizes } from '@tuuject/koi-tokens/dimensions';
import type React from 'react';
import type { ReactElement } from 'react';
import { useTranslation } from 'react-i18next';
import { type ColumnSpec, ListFooter, RowActions, TableShell, useClientPagination } from '@/components/business';
import { ModelCapabilities } from './model-capabilities.tsx';
import type { EditableModel } from './shared.ts';
import type { SyncResult } from './sync.ts';

/**
 * Why 同步能力 left this row alone, written as the fix the operator has to make;
 * null for a row the sync updated or confirmed, which needs no attention.
 */
function SyncNote({ result }: { readonly result: SyncResult }): ReactElement | null {
  const { t } = useTranslation();
  let text: string;
  switch (result.status) {
    case 'missing':
      text = t('image.settings.syncMissing');
      break;
    case 'unavailable':
      text = t('image.settings.syncUnavailable', { reason: result.reason ?? '' });
      break;
    case 'failed':
      text =
        result.reason === undefined
          ? t('image.settings.syncFailedUnknown')
          : t('image.settings.syncFailed', { error: result.reason });
      break;
    case 'updated':
    case 'unchanged':
      return null;
  }
  const failed = result.status === 'failed';
  const iconClass = css({ flexShrink: '0', marginBlockStart: '1' });
  return (
    // Status colour with an icon beside it, never colour alone.
    <p
      className={css({
        margin: '0',
        marginBlockStart: '1',
        display: 'flex',
        alignItems: 'flex-start',
        gap: '1',
        textStyle: 'small',
        color: failed ? 'error-text' : 'warning-text',
        overflowWrap: 'anywhere',
      })}
    >
      {failed ? (
        <ErrorIcon size={sizes['icon-xs']} className={iconClass} />
      ) : (
        <WarningIcon size={sizes['icon-xs']} className={iconClass} />
      )}
      <span>{text}</span>
    </p>
  );
}

/** The row's model cell: what the model is, and why the last sync left it alone. */
function ModelCell({
  model,
  note,
}: {
  readonly model: EditableModel;
  readonly note: SyncResult | undefined;
}): ReactElement {
  const { t } = useTranslation();
  return (
    <div className={css({ minWidth: '0', whiteSpace: 'normal' })}>
      <p className={css({ margin: '0' })}>{model.name}</p>
      <p
        className={css({
          margin: '0',
          display: 'flex',
          flexWrap: 'wrap',
          columnGap: '2',
          textStyle: 'small',
          color: 'text-muted',
          overflowWrap: 'anywhere',
        })}
      >
        <span>{model.upstreamModel}</span>
        <span>{model.providerTag}</span>
        <span>{t('image.settings.credentialRef', { name: model.credentialRef })}</span>
      </p>
      {note === undefined ? null : <SyncNote result={note} />}
    </div>
  );
}

/** The models that will be saved, with editable descriptions kept visible in each row. */
export function ModelList({
  models,
  setModels,
  mergedDuplicates,
  syncNotes,
}: {
  readonly models: readonly EditableModel[];
  readonly setModels: React.Dispatch<React.SetStateAction<EditableModel[]>>;
  readonly mergedDuplicates: number;
  /** Per-row outcome of the last 同步能力, keyed by the row's `key`. */
  readonly syncNotes: ReadonlyMap<string, SyncResult>;
}): ReactElement {
  const { t } = useTranslation();
  const pagination = useClientPagination(models, 'image-settings-models');
  const columns: readonly ColumnSpec<EditableModel>[] = [
    {
      key: 'model',
      title: t('image.settings.modelsPanelTitle'),
      render: (model) => <ModelCell model={model} note={syncNotes.get(model.key)} />,
    },
    {
      key: 'capabilities',
      title: t('image.settings.capabilitiesTitle'),
      className: css({ whiteSpace: 'normal' }),
      render: (model) => <ModelCapabilities capabilities={model.capabilities} />,
    },
    {
      key: 'description',
      title: t('image.settings.modelDescriptionLabel'),
      className: css({ whiteSpace: 'normal' }),
      render: (model) => (
        <div className={css({ display: 'flex', flexDirection: 'column', gap: '1', paddingBlock: '2' })}>
          <Textarea
            id={`model-description-${model.key}`}
            aria-label={t('image.settings.modelDescriptionLabel')}
            rows={2}
            maxLength={1000}
            value={model.description}
            placeholder={t('image.settings.modelDescriptionPlaceholder')}
            onChange={(event) =>
              setModels((current) =>
                current.map((item) => (item.key === model.key ? { ...item, description: event.target.value } : item)),
              )
            }
            dir="auto"
          />
          <p className={css({ textStyle: 'small', color: 'text-muted' })}>{t('image.settings.modelDescriptionHint')}</p>
        </div>
      ),
    },
    {
      key: 'actions',
      title: t('pages.apiKeys.actions'),
      align: 'right',
      // Measured, not guessed: the longest label is de "Entfernen" (84px at the
      // sm button's padding); plus the cell's 32px sides, minus the 8px the
      // action group is pulled outward by, and a little slack.
      width: 112,
      className: css({ whiteSpace: 'nowrap', hyphens: 'none' }),
      render: (model) => (
        <RowActions>
          <Button
            size="sm"
            variant="ghost"
            color="error"
            aria-label={t('image.settings.removeModel', { name: model.name })}
            onClick={() => setModels((current) => current.filter((item) => item.key !== model.key))}
          >
            {t('image.settings.remove')}
          </Button>
        </RowActions>
      ),
    },
  ];

  return (
    <div className={css({ '& > :not(:last-child)': { marginBlockEnd: '3' } })}>
      {mergedDuplicates > 0 ? (
        <Alert tone="info">{t('image.settings.mergedDuplicates', { count: mergedDuplicates })}</Alert>
      ) : null}
      <div>
        <TableShell
          columns={columns}
          data={pagination.items}
          rowKey={(model) => model.key}
          emptyText={t('image.settings.noModelsYet')}
        />
        <ListFooter
          count={pagination.total}
          page={pagination.page}
          pageCount={pagination.pageCount}
          onPageChange={pagination.onPageChange}
        />
      </div>
    </div>
  );
}
