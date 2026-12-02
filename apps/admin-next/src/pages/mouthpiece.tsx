import { useMutation } from '@tanstack/react-query';
import { Alert } from '@tuuject/koi-react/alert';
import { Button } from '@tuuject/koi-react/button';
import { Card } from '@tuuject/koi-react/card';
import { Field } from '@tuuject/koi-react/field';
import { css } from '@tuuject/koi-react/styled-system/css';
import { Textarea } from '@tuuject/koi-react/textarea';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { KvList, ListPageHeader, TechText } from '@/components/business';
import { CopyIcon } from '@/components/icons';
import {
  draftMouthpiece,
  MOUTHPIECE_INTENT_MAX_CHARS,
  MOUTHPIECE_MATERIAL_MAX_CHARS,
  type MouthpieceDraft,
  type MouthpieceDraftRequest,
} from '@/lib/api/mouthpiece.ts';
import { errorMessage } from '@/lib/errors';
import { formatCost, formatDuration, formatNumber } from '@/lib/format';
import { toast } from '@/lib/toast.ts';

/**
 * The mouthpiece: the operator writes what they mean, optionally pastes what
 * they are answering, and the bot words it in its own persona voice. The page
 * only shows the draft; publishing it is the operator's own copy and paste.
 */

function DraftResult({
  result,
  regenerating,
  onRegenerate,
}: {
  readonly result: MouthpieceDraft;
  /** A newer request is in flight; this draft stays until that one succeeds. */
  readonly regenerating: boolean;
  readonly onRegenerate: () => void;
}) {
  const { t } = useTranslation();
  const [copying, setCopying] = useState(false);
  return (
    <div className={css({ display: 'flex', flexDirection: 'column', gap: '4' })}>
      {/* The draft is model output: rendered as text only, line breaks kept. */}
      <p
        data-mouthpiece-draft
        dir="auto"
        className={css({
          margin: '0',
          padding: '4',
          borderRadius: 'xl',
          bg: 'surface-muted',
          whiteSpace: 'pre-wrap',
          overflowWrap: 'anywhere',
        })}
      >
        {result.draft}
      </p>
      <div className={css({ display: 'flex', flexWrap: 'wrap', justifyContent: 'flex-end', gap: '2' })}>
        <Button
          variant="outline"
          color="secondary"
          loading={regenerating}
          loadingLabel={t('pages.mouthpiece.generating')}
          onClick={onRegenerate}
        >
          {t('pages.mouthpiece.regenerate')}
        </Button>
        <Button
          iconStart={<CopyIcon />}
          disabled={copying}
          onClick={async () => {
            setCopying(true);
            try {
              await navigator.clipboard.writeText(result.draft);
              toast.success(t('common.copied'));
            } catch {
              toast.error(t('pages.mouthpiece.copyFailed'));
            } finally {
              setCopying(false);
            }
          }}
        >
          {t('pages.mouthpiece.copy')}
        </Button>
      </div>
      <KvList
        items={[
          { label: t('pages.mouthpiece.model'), value: <TechText>{`${result.provider} / ${result.model}`}</TechText> },
          {
            label: t('pages.mouthpiece.tokens'),
            value: (
              <span className={css({ fontVariantNumeric: 'tabular-nums' })}>
                {t('pages.mouthpiece.tokenSplit', {
                  input: formatNumber(result.usage.input_tokens),
                  output: formatNumber(result.usage.output_tokens),
                })}
              </span>
            ),
          },
          { label: t('pages.mouthpiece.cost'), value: formatCost(result.usage.cost) },
          { label: t('pages.mouthpiece.duration'), value: formatDuration(result.duration_ms) },
        ]}
      />
    </div>
  );
}

/** A draft the page keeps showing, with the request it answered. */
interface KeptDraft {
  readonly request: MouthpieceDraftRequest;
  readonly result: MouthpieceDraft;
}

export default function MouthpiecePage() {
  const { t } = useTranslation();
  const [material, setMaterial] = useState('');
  const [intent, setIntent] = useState('');
  // The last draft that succeeded. A mutation drops its data as soon as it runs
  // again, so the draft lives here: a newer attempt replaces it only by
  // succeeding, and a failed one leaves it on screen to copy.
  const [kept, setKept] = useState<KeptDraft | null>(null);

  const draft = useMutation({
    mutationFn: (request: MouthpieceDraftRequest) => draftMouthpiece(request),
    // A paid call: offline it fails now instead of pausing and firing later,
    // after the operator may have left the page.
    networkMode: 'always',
    onSuccess: (result, request) => setKept({ request, result }),
  });

  const trimmedIntent = intent.trim();
  const generate = () => {
    draft.mutate({ intent: trimmedIntent, ...(material.trim() === '' ? {} : { material }) });
  };
  // "Retry" repeats the request that just failed.
  const failed = draft.isError ? draft.variables : undefined;
  const failure =
    failed === undefined ? null : (
      <Alert
        tone="error"
        action={
          <Button variant="outline" color="secondary" onClick={() => draft.mutate(failed)}>
            {t('common.retry')}
          </Button>
        }
      >
        {errorMessage(draft.error)}
      </Alert>
    );

  return (
    <div>
      <ListPageHeader title={t('pages.mouthpiece.title')} />
      <div className={css({ display: 'grid', gap: '6' })}>
        <Card>
          <div className={css({ display: 'flex', flexDirection: 'column', gap: '4' })}>
            <Field label={t('pages.mouthpiece.materialLabel')} optional>
              <Textarea
                value={material}
                onChange={(event) => setMaterial(event.target.value)}
                rows={8}
                maxLength={MOUTHPIECE_MATERIAL_MAX_CHARS}
                dir="auto"
              />
            </Field>
            <Field label={t('pages.mouthpiece.intentLabel')} required>
              <Textarea
                value={intent}
                onChange={(event) => setIntent(event.target.value)}
                rows={3}
                maxLength={MOUTHPIECE_INTENT_MAX_CHARS}
                dir="auto"
              />
            </Field>
            <div className={css({ display: 'flex', flexWrap: 'wrap', justifyContent: 'flex-end', gap: '2' })}>
              <Button
                loading={draft.isPending}
                loadingLabel={t('pages.mouthpiece.generating')}
                disabled={trimmedIntent === ''}
                onClick={generate}
              >
                {t('pages.mouthpiece.generate')}
              </Button>
            </div>
          </div>
        </Card>
        <Card title={t('pages.mouthpiece.resultTitle')}>
          {kept !== null ? (
            <div className={css({ display: 'flex', flexDirection: 'column', gap: '4' })}>
              {failure}
              {/* "Regenerate" repeats the request this draft answered, not whatever the form holds now. */}
              <DraftResult
                result={kept.result}
                regenerating={draft.isPending}
                onRegenerate={() => draft.mutate(kept.request)}
              />
            </div>
          ) : draft.isPending ? (
            <p role="status" className={css({ margin: '0', color: 'text-muted' })}>
              {t('pages.mouthpiece.generating')}
            </p>
          ) : (
            (failure ?? <p className={css({ margin: '0', color: 'text-muted' })}>{t('pages.mouthpiece.empty')}</p>)
          )}
        </Card>
      </div>
    </div>
  );
}
