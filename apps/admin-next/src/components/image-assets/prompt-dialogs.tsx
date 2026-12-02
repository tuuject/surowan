import { useMutation } from '@tanstack/react-query';
import { Button } from '@tuuject/koi-react/button';
import { Dialog } from '@tuuject/koi-react/dialog';
import { Field } from '@tuuject/koi-react/field';
import { Input } from '@tuuject/koi-react/input';
import { css } from '@tuuject/koi-react/styled-system/css';
import { Switch } from '@tuuject/koi-react/switch';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { SettingRow } from '@/components/business';
import { MarkdownInput } from '@/components/prompts/markdown-input';
import { createImagePrompt, type ImagePromptAsset, updateImagePrompt } from '@/lib/api/images.ts';
import { errorMessage } from '@/lib/errors';
import { toast } from '@/lib/toast.ts';

/**
 * The assets page's prompt-asset dialogs. Both stay mounted and are driven by
 * their open edge, so Base UI can play both transitions; the draft is replaced
 * on the open edge only, never on close: what was typed stays on screen
 * through the exit fade.
 */

export function PromptCreateDialog({ open, onDone }: { readonly open: boolean; readonly onDone: () => void }) {
  const { t } = useTranslation();
  const [name, setName] = useState('');
  const [body, setBody] = useState('');
  const [wasOpen, setWasOpen] = useState(open);
  if (wasOpen !== open) {
    setWasOpen(open);
    if (open) {
      setName('');
      setBody('');
    }
  }
  const create = useMutation({
    mutationFn: () => createImagePrompt({ name, body }),
    onSuccess: () => {
      toast.success(t('image.assets.createdToast'));
      onDone();
    },
    onError: (error) => {
      toast.error(errorMessage(error));
    },
  });
  return (
    <Dialog
      open={open}
      onOpenChange={(next) => !next && !create.isPending && onDone()}
      title={t('image.assets.newAsset')}
      description={t('image.assets.bodyPlaceholder')}
      footer={
        <>
          <Button variant="ghost" color="secondary" onClick={onDone} disabled={create.isPending}>
            {t('common.cancel')}
          </Button>
          <Button
            onClick={() => create.mutate()}
            disabled={create.isPending || name.trim() === '' || body.trim() === ''}
          >
            {create.isPending ? t('common.submitting') : t('common.create')}
          </Button>
        </>
      }
    >
      <div className={css({ '& > :not(:last-child)': { marginBlockEnd: '3' } })}>
        <Input
          value={name}
          onChange={(event) => setName(event.target.value)}
          placeholder={t('image.assets.namePlaceholder')}
          aria-label={t('image.assets.namePlaceholder')}
          dir="auto"
        />
        <MarkdownInput
          value={body}
          onChange={setBody}
          minHeight="112px"
          placeholder={t('image.assets.bodyPlaceholder')}
          aria-label={t('image.assets.bodyPlaceholder')}
        />
      </div>
    </Dialog>
  );
}

export function PromptEditDialog({
  target,
  onClose,
  onSaved,
}: {
  readonly target: ImagePromptAsset | null;
  readonly onClose: () => void;
  readonly onSaved: (id: string) => void;
}) {
  const { t } = useTranslation();
  const [wasOpen, setWasOpen] = useState(false);
  const [initial, setInitial] = useState<ImagePromptAsset | null>(null);
  const [name, setName] = useState('');
  const [body, setBody] = useState('');
  const [agentVisible, setAgentVisible] = useState(false);
  const open = target !== null;
  if (wasOpen !== open) {
    setWasOpen(open);
    if (target !== null) {
      // Keep the baseline while closing so the exit animation still has content.
      setInitial(target);
      setName(target.name);
      setBody(target.body);
      setAgentVisible(target.agentVisible);
    }
  }

  const save = useMutation({
    mutationFn: ({ id, patch }: { id: string; patch: Parameters<typeof updateImagePrompt>[1] }) =>
      updateImagePrompt(id, patch),
    onSuccess: (asset) => {
      toast.success(t('image.assets.savedToast'));
      onSaved(asset.id);
    },
    onError: (error) => {
      toast.error(errorMessage(error));
    },
  });

  const bodyChanged = body !== initial?.body;

  function handleSave() {
    if (initial === null) {
      return;
    }
    // An unchanged visibility switch must never overwrite another admin's change.
    const patch = {
      ...(name.trim() === initial.name ? {} : { name: name.trim() }),
      ...(bodyChanged ? { body } : {}),
      ...(agentVisible === initial.agentVisible ? {} : { agentVisible }),
    };
    if (Object.keys(patch).length === 0) {
      onClose();
    } else {
      save.mutate({ id: initial.id, patch });
    }
  }

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => !next && !save.isPending && onClose()}
      title={initial === null ? '' : t('image.assets.editTitle', { name: initial.name })}
      footer={
        <>
          <Button variant="ghost" color="secondary" onClick={onClose} disabled={save.isPending}>
            {t('common.cancel')}
          </Button>
          <Button
            onClick={handleSave}
            disabled={save.isPending || name.trim() === '' || (bodyChanged && body.trim() === '')}
          >
            {save.isPending ? t('common.submitting') : t('image.assets.save')}
          </Button>
        </>
      }
    >
      <div className={css({ display: 'flex', flexDirection: 'column', gap: '4' })}>
        <Field label={t('image.assets.columnName')}>
          <Input value={name} onChange={(event) => setName(event.target.value)} disabled={save.isPending} dir="auto" />
        </Field>
        <Field label={t('image.generations.columnPrompt')}>
          <MarkdownInput value={body} onChange={setBody} minHeight="112px" disabled={save.isPending} />
        </Field>
        <SettingRow label={t('image.assets.agentVisible')}>
          {({ id }) => (
            <Switch id={id} checked={agentVisible} onCheckedChange={setAgentVisible} disabled={save.isPending} />
          )}
        </SettingRow>
      </div>
    </Dialog>
  );
}
