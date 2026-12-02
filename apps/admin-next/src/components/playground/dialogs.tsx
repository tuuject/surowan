import { useMutation, useQueryClient } from '@tanstack/react-query';
import { Button } from '@tuuject/koi-react/button';
import { Dialog } from '@tuuject/koi-react/dialog';
import { Field } from '@tuuject/koi-react/field';
import { Input } from '@tuuject/koi-react/input';
import { Select } from '@tuuject/koi-react/select';
import { css } from '@tuuject/koi-react/styled-system/css';
import { Switch } from '@tuuject/koi-react/switch';
import { type FormEvent, type ReactElement, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { SettingRow } from '@/components/business';
import {
  addPlaygroundParticipant,
  createPlaygroundRoom,
  type PlaygroundRoom,
  type PlaygroundRoomDetail,
  setPlaygroundCapabilities,
} from '@/lib/api/playground.ts';
import { errorMessage } from '@/lib/errors';
import { formatTime } from '@/lib/format';
import { toast } from '@/lib/toast.ts';
import { outcomeUnknown } from './shared.tsx';

type PayloadKey = {
  readonly keyFor: (payload: unknown) => string;
  readonly settle: () => void;
};

interface CreateRoomDialogProps {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  /** Bumped by the page before each open, so the form fields start clean without remounting the Dialog. */
  readonly session: number;
  /** Owned by the page, so closing and reopening the form never loses a request key. */
  readonly requestKey: PayloadKey;
  readonly onCreated: (roomId: string, session: number) => void;
}

export function CreateRoomDialog({
  open,
  onOpenChange,
  session,
  requestKey,
  onCreated,
}: CreateRoomDialogProps): ReactElement {
  const { t } = useTranslation();
  const [pending, setPending] = useState(false);
  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!next && pending) {
          return;
        }
        onOpenChange(next);
      }}
      title={t('playground.rooms.create')}
      description={t('playground.rooms.createHint')}
    >
      <CreateRoomForm
        key={session}
        session={session}
        requestKey={requestKey}
        onCreated={onCreated}
        onClose={() => onOpenChange(false)}
        onPendingChange={setPending}
      />
    </Dialog>
  );
}

function CreateRoomForm({
  session,
  requestKey,
  onCreated,
  onClose,
  onPendingChange,
}: {
  readonly session: number;
  readonly requestKey: PayloadKey;
  readonly onCreated: (roomId: string, session: number) => void;
  readonly onClose: () => void;
  readonly onPendingChange: (pending: boolean) => void;
}): ReactElement {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const [title, setTitle] = useState('');
  const [members, setMembers] = useState('');

  const create = useMutation({
    mutationFn: (body: Parameters<typeof createPlaygroundRoom>[0]) => createPlaygroundRoom(body),
    onMutate: () => onPendingChange(true),
    onSettled: () => onPendingChange(false),
    onSuccess: (result) => {
      requestKey.settle();
      void queryClient.invalidateQueries({ queryKey: ['playground-rooms'] });
      onCreated(result.room.id, session);
    },
    onError: (error) => {
      // A refusal frees the key; an unknown outcome keeps it, so sending the
      // same form again answers with the room it may have created.
      if (!outcomeUnknown(error)) {
        requestKey.settle();
      }
      toast.error(t('playground.errors.failure', { message: errorMessage(error) }));
    },
  });

  const submit = (event: FormEvent<HTMLFormElement>): void => {
    event.preventDefault();
    const payload = {
      title: title.trim().length === 0 ? t('playground.title') : title.trim(),
      members: members
        .split(/[,，、،]/)
        .map((name) => name.trim())
        .filter((name) => name.length > 0)
        .map((name) => ({ name })),
    };
    create.mutate({ ...payload, request_key: requestKey.keyFor(payload) });
  };

  return (
    <form onSubmit={submit} className={css({ display: 'flex', flexDirection: 'column', gap: '4' })}>
      <Field label={t('playground.rooms.createTitle')}>
        <Input value={title} onChange={(event) => setTitle(event.target.value)} dir="auto" autoFocus />
      </Field>
      <Field label={t('playground.rooms.createMembers')} help={t('playground.rooms.membersHelp')}>
        <Input
          value={members}
          onChange={(event) => setMembers(event.target.value)}
          placeholder={t('playground.rooms.membersPlaceholder')}
          dir="auto"
        />
      </Field>
      {create.isError ? (
        <p role="alert" className={css({ margin: '0', color: 'error-text', overflowWrap: 'anywhere' })}>
          {t('playground.errors.failure', { message: errorMessage(create.error) })}
        </p>
      ) : null}
      <div className={css({ display: 'flex', justifyContent: 'flex-end', gap: '2', marginBlockStart: '1' })}>
        <Button variant="ghost" color="secondary" disabled={create.isPending} onClick={onClose}>
          {t('common.cancel')}
        </Button>
        <Button type="submit" loading={create.isPending} loadingLabel={t('common.submitting')}>
          {t('common.create')}
        </Button>
      </div>
    </form>
  );
}

interface AddMemberDialogProps {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly session: number;
  readonly roomId: string;
  readonly requestKey: PayloadKey;
  readonly onAdded: (memberId: string) => void;
}

export function AddMemberDialog({
  open,
  onOpenChange,
  session,
  roomId,
  requestKey,
  onAdded,
}: AddMemberDialogProps): ReactElement {
  const { t } = useTranslation();
  const [pending, setPending] = useState(false);
  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!next && pending) {
          return;
        }
        onOpenChange(next);
      }}
      title={t('playground.members.addTitle')}
    >
      <AddMemberForm
        key={session}
        roomId={roomId}
        requestKey={requestKey}
        onAdded={onAdded}
        onClose={() => onOpenChange(false)}
        onPendingChange={setPending}
      />
    </Dialog>
  );
}

function AddMemberForm({
  roomId,
  requestKey,
  onAdded,
  onClose,
  onPendingChange,
}: {
  readonly roomId: string;
  readonly requestKey: PayloadKey;
  readonly onAdded: (memberId: string) => void;
  readonly onClose: () => void;
  readonly onPendingChange: (pending: boolean) => void;
}): ReactElement {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const [name, setName] = useState('');
  const [role, setRole] = useState<'member' | 'admin'>('member');

  const add = useMutation({
    mutationFn: (body: Parameters<typeof addPlaygroundParticipant>[1]) => addPlaygroundParticipant(roomId, body),
    onMutate: () => onPendingChange(true),
    onSettled: () => onPendingChange(false),
    onSuccess: (result) => {
      requestKey.settle();
      void queryClient.invalidateQueries({ queryKey: ['playground-room', roomId] });
      onAdded(result.member.id);
    },
    onError: (error) => {
      if (!outcomeUnknown(error)) {
        requestKey.settle();
      }
      toast.error(t('playground.errors.failure', { message: errorMessage(error) }));
    },
  });

  const submit = (event: FormEvent<HTMLFormElement>): void => {
    event.preventDefault();
    const payload = { name: name.trim(), role };
    add.mutate({ ...payload, request_key: requestKey.keyFor(payload) });
  };

  return (
    <form onSubmit={submit} className={css({ display: 'flex', flexDirection: 'column', gap: '4' })}>
      <Field label={t('playground.members.name')}>
        <Input value={name} onChange={(event) => setName(event.target.value)} dir="auto" autoFocus />
      </Field>
      <Field label={t('playground.members.role')}>
        <Select value={role} onChange={(event) => setRole(event.target.value === 'admin' ? 'admin' : 'member')}>
          <option value="member">{t('playground.members.member')}</option>
          <option value="admin">{t('playground.members.admin')}</option>
        </Select>
      </Field>
      {add.isError ? (
        <p role="alert" className={css({ margin: '0', color: 'error-text', overflowWrap: 'anywhere' })}>
          {t('playground.errors.failure', { message: errorMessage(add.error) })}
        </p>
      ) : null}
      <div className={css({ display: 'flex', justifyContent: 'flex-end', gap: '2', marginBlockStart: '1' })}>
        <Button variant="ghost" color="secondary" disabled={add.isPending} onClick={onClose}>
          {t('common.cancel')}
        </Button>
        <Button
          type="submit"
          loading={add.isPending}
          loadingLabel={t('common.submitting')}
          disabled={name.trim().length === 0}
        >
          {t('playground.members.add')}
        </Button>
      </div>
    </form>
  );
}

interface RoomSettingsDialogProps {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly roomId: string;
  readonly room: PlaygroundRoom | undefined;
  readonly detail: PlaygroundRoomDetail | undefined;
}

export function RoomSettingsDialog({
  open,
  onOpenChange,
  roomId,
  room,
  detail,
}: RoomSettingsDialogProps): ReactElement {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const capabilities = useMutation({
    mutationFn: (enabled: boolean) =>
      setPlaygroundCapabilities(roomId, { image_enabled: enabled, revision: room?.revision ?? '0' }),
    onSuccess: (result) => {
      // Carry the new revision into the cached detail before the refetch, so a
      // Release clicked right after closing the dialog never sends the old one.
      queryClient.setQueryData<PlaygroundRoomDetail | undefined>(['playground-room', roomId], (current) =>
        current === undefined ? current : { ...current, room: { ...current.room, ...result.room } },
      );
      void queryClient.invalidateQueries({ queryKey: ['playground-room', roomId] });
    },
    onError: (error) => {
      toast.error(errorMessage(error));
      void queryClient.invalidateQueries({ queryKey: ['playground-room', roomId] });
    },
  });
  const changedBy = room?.image_enabled_by ?? null;
  const staged = detail?.staged_assets.length ?? 0;
  const expired = room?.expired_inputs ?? 0;

  return (
    <Dialog open={open} onOpenChange={onOpenChange} title={t('playground.settings.title')}>
      <div className={css({ display: 'flex', flexDirection: 'column', gap: '4' })}>
        <SettingRow
          label={t('playground.settings.image')}
          description={
            <>
              {t('playground.settings.imageHint')}
              <br />
              {t('playground.settings.imageBoundary')}
            </>
          }
          hint={
            changedBy === null
              ? undefined
              : t('playground.settings.imageChangedBy', {
                  actor: changedBy,
                  time: formatTime(room?.image_enabled_at ?? null),
                })
          }
        >
          {({ id, describedBy }) => (
            <Switch
              id={id}
              aria-describedby={describedBy}
              checked={room?.image_enabled === true}
              onCheckedChange={(checked) => capabilities.mutate(checked)}
              disabled={room === undefined || capabilities.isPending}
            />
          )}
        </SettingRow>
        {staged > 0 ? (
          <p className={css({ margin: '0', textStyle: 'small', color: 'text-muted' })}>
            {t('playground.settings.stagedAssets', { count: staged })}
          </p>
        ) : null}
        {expired > 0 ? (
          <p className={css({ margin: '0', textStyle: 'small', color: 'text-muted' })}>
            {t('playground.settings.expiredInputs', { count: expired })}
          </p>
        ) : null}
      </div>
    </Dialog>
  );
}
