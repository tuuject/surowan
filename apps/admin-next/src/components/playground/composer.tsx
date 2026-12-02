import { Alert } from '@tuuject/koi-react/alert';
import { Button, IconButton } from '@tuuject/koi-react/button';
import { ChevronDownIcon, CloseIcon, PlusIcon, UploadIcon } from '@tuuject/koi-react/icons';
import { Menu } from '@tuuject/koi-react/menu';
import { Spinner } from '@tuuject/koi-react/spinner';
import { css } from '@tuuject/koi-react/styled-system/css';
import { Textarea } from '@tuuject/koi-react/textarea';
import { type KeyboardEvent, type ReactElement, useId } from 'react';
import { useTranslation } from 'react-i18next';
import { useTextDirection } from '@/components/app-direction';
import { SendIcon } from '@/components/icons';
import { playgroundAssetUrl, type PlaygroundParticipant } from '@/lib/api/playground.ts';
import { SUPPORTED_IMAGE_TYPES } from './shared.tsx';
import { MemberAvatar } from './member-avatar.tsx';

const ADD_MEMBER = 'add-member';

/** Button wraps children in one label span; the sender chip lays out inside it. */
const SENDER_CHIP = css({
  '& > span': { display: 'flex', alignItems: 'center', gap: '2', minWidth: '0' },
});

interface ComposerProps {
  readonly roomId: string;
  /** Humans only; the bot identity is never a sender. */
  readonly members: readonly PlaygroundParticipant[];
  readonly senderId: string;
  readonly draft: string;
  readonly replySeq: string | null;
  readonly replyName: string | null;
  readonly replyExcerpt: string | null;
  readonly attachments: readonly string[];
  readonly unresolved: boolean;
  readonly locked: boolean;
  readonly uploading: boolean;
  readonly submitting: boolean;
  readonly sendBlocked: boolean;
  readonly onSelectSender: (memberId: string) => void;
  readonly onAddMember: () => void;
  readonly onChangeDraft: (text: string) => void;
  readonly onClearReply: () => void;
  readonly onRemoveAttachment: (assetId: string) => void;
  readonly onAttach: (files: readonly File[]) => void;
  readonly onSend: () => void;
  readonly onDiscardUnresolved: () => void;
}

/** The composer: who speaks, what they reply to, the draft, images and Send. */
export function Composer({
  roomId,
  members,
  senderId,
  draft,
  replySeq,
  replyName,
  replyExcerpt,
  attachments,
  unresolved,
  locked,
  uploading,
  submitting,
  sendBlocked,
  onSelectSender,
  onAddMember,
  onChangeDraft,
  onClearReply,
  onRemoveAttachment,
  onAttach,
  onSend,
  onDiscardUnresolved,
}: ComposerProps): ReactElement {
  const { t } = useTranslation();
  const direction = useTextDirection();
  const fileInputId = useId();
  const sender = members.find((member) => member.id === senderId) ?? members[0];
  const canSend = !submitting && !uploading && !sendBlocked && sender !== undefined;

  if (sender === undefined) {
    return (
      <div
        className={css({
          flexShrink: '0',
          borderTopWidth: '1px',
          borderColor: 'divider',
          padding: '4',
          display: 'flex',
          flexWrap: 'wrap',
          alignItems: 'center',
          gap: '3',
        })}
      >
        <p className={css({ margin: '0', flex: '1 1 200px', color: 'text-muted' })}>
          {t('playground.composer.noMembers')}
        </p>
        <Button variant="outline" color="secondary" iconStart={<PlusIcon />} onClick={onAddMember}>
          {t('playground.members.add')}
        </Button>
      </div>
    );
  }

  const items = [
    ...members.map((member) => ({
      value: member.id,
      textValue: member.name,
      current: member.id === sender.id,
      label: (
        <span className={css({ display: 'flex', alignItems: 'center', gap: '2' })}>
          <MemberAvatar id={member.id} name={member.name} isBot={false} />
          <span dir="auto">{member.name}</span>
          {member.role === 'admin' ? (
            <span className={css({ marginInlineStart: 'auto', textStyle: 'small', color: 'text-muted' })}>
              {t('playground.members.admin')}
            </span>
          ) : null}
        </span>
      ),
    })),
    'separator' as const,
    { value: ADD_MEMBER, label: t('playground.composer.addMember'), icon: <PlusIcon /> },
  ];

  const send = (): void => {
    if (canSend) {
      onSend();
    }
  };

  return (
    <div
      className={css({
        flexShrink: '0',
        borderTopWidth: '1px',
        borderColor: 'divider',
        paddingInline: '3',
        paddingBlock: '2',
        display: 'flex',
        flexDirection: 'column',
        gap: '2',
      })}
    >
      <div className={css({ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: '2' })}>
        <Menu
          items={items}
          onSelect={(value) => {
            if (value === ADD_MEMBER) {
              onAddMember();
            } else {
              onSelectSender(value);
            }
          }}
          trigger={
            <Button
              type="button"
              variant="outline"
              color="secondary"
              disabled={locked}
              aria-label={t('playground.composer.identify', { name: sender.name })}
              iconEnd={<ChevronDownIcon />}
              className={SENDER_CHIP}
            >
              <MemberAvatar id={sender.id} name={sender.name} isBot={false} />
              <span dir="auto" className={css({ maxWidth: '160px', truncate: true })}>
                {sender.name}
              </span>
            </Button>
          }
        />
        {replySeq === null ? null : (
          <div
            className={css({
              display: 'flex',
              alignItems: 'center',
              gap: '1',
              minWidth: '0',
              color: 'text-muted',
            })}
          >
            <span className={css({ textStyle: 'small', minWidth: '0', overflowWrap: 'anywhere' })}>
              {replyName === null
                ? t('playground.timeline.replyToOlder', { seq: replySeq ?? '' })
                : t('playground.timeline.replyTo', { name: replyName, excerpt: replyExcerpt ?? '' })}
            </span>
            <IconButton
              label={t('playground.composer.clearReply')}
              icon={<CloseIcon />}
              variant="ghost"
              color="secondary"
              disabled={locked}
              onClick={onClearReply}
            />
          </div>
        )}
      </div>

      {attachments.length === 0 ? null : (
        <ul className={css({ display: 'flex', flexWrap: 'wrap', gap: '2' })}>
          {attachments.map((assetId) => (
            <li key={assetId} className={css({ position: 'relative' })}>
              <img
                src={playgroundAssetUrl(roomId, assetId)}
                alt={t('playground.composer.image')}
                className={css({
                  display: 'block',
                  width: '72px',
                  height: '72px',
                  objectFit: 'cover',
                  borderRadius: 'lg',
                  borderWidth: '1px',
                  borderColor: 'border',
                })}
              />
              <IconButton
                label={t('playground.composer.removeAttachment')}
                icon={<CloseIcon />}
                variant="soft"
                color="secondary"
                className={css({
                  position: 'absolute',
                  insetBlockEnd: '-2',
                  insetInlineEnd: '-2',
                  borderWidth: '1px',
                  borderColor: 'border',
                })}
                disabled={locked}
                onClick={() => onRemoveAttachment(assetId)}
              />
            </li>
          ))}
        </ul>
      )}

      <Textarea
        value={draft}
        onChange={(event) => onChangeDraft(event.target.value)}
        onKeyDown={(event: KeyboardEvent<HTMLTextAreaElement>) => {
          if (event.key === 'Enter' && !event.shiftKey && !(event.nativeEvent.isComposing || event.keyCode === 229)) {
            event.preventDefault();
            send();
          }
        }}
        onPaste={(event) => {
          if (locked || uploading) {
            return;
          }
          const files: File[] = [];
          for (const item of event.clipboardData.items) {
            if (item.kind !== 'file') {
              continue;
            }
            const file = item.getAsFile();
            if (file !== null && (SUPPORTED_IMAGE_TYPES as readonly string[]).includes(file.type)) {
              files.push(file);
            }
          }
          if (files.length > 0) {
            event.preventDefault();
            onAttach(files);
          }
        }}
        rows={1}
        readOnly={locked}
        aria-label={t('playground.composer.message')}
        placeholder={t('playground.composer.placeholder', { name: sender.name })}
        dir={draft.length === 0 ? direction : 'auto'}
        className={css({
          minHeight: 'control-md',
          maxHeight: '136px',
          fieldSizing: 'content',
          resize: 'none',
        })}
      />

      {unresolved ? (
        <Alert
          tone="info"
          title={t('playground.composer.unresolved')}
          action={
            <Button variant="ghost" color="secondary" size="sm" disabled={submitting} onClick={onDiscardUnresolved}>
              {t('playground.composer.unresolvedEdit')}
            </Button>
          }
        >
          {t('playground.composer.unresolvedHint')}
        </Alert>
      ) : null}

      <div className={css({ display: 'flex', alignItems: 'center', gap: '2' })}>
        <input
          id={fileInputId}
          type="file"
          accept={SUPPORTED_IMAGE_TYPES.join(',')}
          multiple
          hidden
          onChange={(event) => {
            const files = [...(event.target.files ?? [])];
            event.target.value = '';
            if (files.length > 0) {
              onAttach(files);
            }
          }}
        />
        <IconButton
          label={t('playground.composer.attach')}
          icon={uploading ? <Spinner size="sm" label={t('playground.composer.uploading')} /> : <UploadIcon />}
          variant="outline"
          color="secondary"
          disabled={locked || uploading}
          onClick={() => document.getElementById(fileInputId)?.click()}
        />
        <Button
          type="button"
          className={css({ marginInlineStart: 'auto' })}
          onClick={send}
          disabled={!canSend}
          iconStart={<SendIcon />}
        >
          {submitting ? t('playground.composer.sending') : t('playground.composer.send')}
        </Button>
      </div>
    </div>
  );
}
