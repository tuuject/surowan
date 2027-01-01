import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useRef, useState } from 'react';
import { useLeaveHold } from '@/hooks/use-leave-hold';
import type { ConnectionPatch } from './api/connection.ts';
import { ApiError } from './api/core.ts';
import { type DiscordUpdateResponse, type DiscordView, patchDiscord } from './api/discord.ts';
import { patchTelegram, type TelegramUpdateResponse, type TelegramView } from './api/telegram.ts';
import { fetchDiscordConnection, fetchTelegramConnection } from './connection-query.ts';
import type { ChatHost } from './host.ts';
import { discordQuery, keychainQuery, overviewQuery, telegramQuery } from './queries.ts';
import { useProviderWrite } from './use-provider-write.ts';

export interface ConnectionSaveInput {
  readonly patch: ConnectionPatch;
  readonly revision: string;
  /** The view revision rendered when the save started; its stale props are ignored after success. */
  readonly supersededRevision: string;
}

export interface SavedConnection {
  readonly id: number;
  readonly view: TelegramView | DiscordView;
  readonly supersededRevision: string;
}

/** A post-write apply failure left the response's new snapshot on disk. */
export interface CommittedConnection {
  readonly id: number;
  readonly view: TelegramView | DiscordView;
  readonly supersededRevision: string;
}

export type ReloadConnectionResult =
  | { readonly ok: true; readonly view: TelegramView | DiscordView }
  | { readonly ok: false; readonly error: unknown };

interface SafeSaveVariables {
  readonly revision: string;
  readonly supersededRevision: string;
}

type ConnectionResult = TelegramUpdateResponse | DiscordUpdateResponse;

function stripApply(result: ConnectionResult): TelegramView | DiscordView {
  const { apply: _apply, ...view } = result;
  return view;
}

function isFileWrittenError(error: unknown): boolean {
  return (
    error instanceof ApiError &&
    typeof error.payload === 'object' &&
    error.payload !== null &&
    (error.payload as { readonly file_written?: unknown }).file_written === true
  );
}

/** Keeps the original API error shape and carries the snapshot read after a committed write. */
class FileWrittenSaveError extends ApiError {
  readonly recovered: TelegramView | DiscordView | undefined;

  constructor(error: ApiError, recovered: TelegramView | DiscordView | undefined) {
    super(error.status, error.code, error.message, error.payload);
    this.name = 'FileWrittenSaveError';
    this.recovered = recovered;
  }
}

/**
 * One save mutation for a whole connection page. It lives above the form so a
 * failed apply's message survives re-renders, and the request patch (which can
 * carry a plaintext token) travels through a ref rather than mutation variables;
 * the mutation cache only ever holds the revision metadata. A committed-but-
 * unapplied write reconciles its saved snapshot inside the mutation, keeping
 * the form locked until the read-back settles. A successful write publishes the
 * returned view, refreshes the derived views the page affects, and announces
 * the apply once.
 */
export function useConnectionSave(host: ChatHost) {
  const queryClient = useQueryClient();
  const write = useProviderWrite();
  const [saved, setSaved] = useState<SavedConnection | null>(null);
  const [committed, setCommitted] = useState<CommittedConnection | null>(null);
  const [recoveryNeeded, setRecoveryNeeded] = useState(false);
  const pendingPatch = useRef<ConnectionPatch | null>(null);
  const inFlight = useRef(false);
  const leave = useLeaveHold();
  const queryKey = host === 'telegram' ? telegramQuery.queryKey : discordQuery.queryKey;

  /**
   * Refreshes through the shared connection query: cancel any in-flight poll
   * first so a stale response cannot win, then fetchQuery coordinates with
   * later polls and is aborted with the protected cache on sign-out.
   */
  const fetchLatest = async (): Promise<ReloadConnectionResult> => {
    await queryClient.cancelQueries({ queryKey, exact: true });
    try {
      const fresh =
        host === 'telegram'
          ? await queryClient.fetchQuery({
              queryKey: telegramQuery.queryKey,
              queryFn: fetchTelegramConnection,
              staleTime: 0,
              networkMode: 'always',
            })
          : await queryClient.fetchQuery({
              queryKey: discordQuery.queryKey,
              queryFn: fetchDiscordConnection,
              staleTime: 0,
              networkMode: 'always',
            });
      return { ok: true, view: fresh };
    } catch (error) {
      return { ok: false, error };
    }
  };

  const mutation = useMutation<ConnectionResult, Error, SafeSaveVariables>({
    mutationFn: async ({ revision }) => {
      const patch = pendingPatch.current;
      pendingPatch.current = null;
      if (patch === null) {
        throw new Error('Connection patch was not prepared');
      }
      try {
        return host === 'telegram' ? await patchTelegram(patch, revision) : await patchDiscord(patch, revision);
      } catch (error) {
        if (isFileWrittenError(error) && error instanceof ApiError) {
          const recovery = await fetchLatest();
          throw new FileWrittenSaveError(error, recovery.ok ? recovery.view : undefined);
        }
        throw error;
      }
    },
    gcTime: 0,
    networkMode: 'always',
    retry: false,
    onSuccess: (result, variables) => {
      leave.goOn();
      const view = stripApply(result);
      queryClient.setQueryData(queryKey, view);
      setRecoveryNeeded(false);
      setSaved((previous) => ({
        id: (previous?.id ?? 0) + 1,
        view,
        supersededRevision: variables.supersededRevision,
      }));
      void Promise.all([
        queryClient.invalidateQueries({ queryKey: keychainQuery.queryKey }),
        queryClient.invalidateQueries({ queryKey: ['warnings'] }),
        queryClient.invalidateQueries({ queryKey: overviewQuery.queryKey }),
      ]);
      write.succeeded(result.apply);
    },
    onError: (error, variables) => {
      // Refresh even on failure: a failed apply may already have written the
      // file, and a conflict needs the latest snapshot for "Discard changes".
      write.failed(error);
      void queryClient.invalidateQueries({ queryKey: keychainQuery.queryKey });
      const fileWritten = error instanceof FileWrittenSaveError || isFileWrittenError(error);
      if (fileWritten) {
        void Promise.all([
          queryClient.invalidateQueries({ queryKey: ['warnings'] }),
          queryClient.invalidateQueries({ queryKey: overviewQuery.queryKey }),
        ]);
      }
      if (error instanceof FileWrittenSaveError) {
        if (error.recovered === undefined) {
          setRecoveryNeeded(true);
        } else {
          setRecoveryNeeded(false);
          setCommitted((previous) => ({
            id: (previous?.id ?? 0) + 1,
            view: error.recovered as TelegramView | DiscordView,
            supersededRevision: variables.revision,
          }));
        }
      }
    },
    onSettled: () => {
      inFlight.current = false;
    },
  });

  const mutate = (input: ConnectionSaveInput, options?: Parameters<typeof mutation.mutate>[1]): boolean => {
    if (inFlight.current || mutation.isPending) {
      return false;
    }
    inFlight.current = true;
    pendingPatch.current = input.patch;
    mutation.mutate({ revision: input.revision, supersededRevision: input.supersededRevision }, options);
    return true;
  };

  const reset = (): boolean => {
    if (inFlight.current) {
      return false;
    }
    mutation.reset();
    return true;
  };

  const isBusy = (): boolean => inFlight.current || mutation.isPending;

  // Do not expose `mutateAsync`: it would bypass the pending patch prepared by `mutate`.
  const { mutateAsync: _mutateAsync, mutate: _rawMutate, reset: _rawReset, ...mutationState } = mutation;

  return {
    ...mutationState,
    leave,
    mutate,
    reset,
    isBusy,
    saved,
    committed,
    recoveryNeeded,
    clearRecovery: () => setRecoveryNeeded(false),
    reloadLatest: fetchLatest,
  };
}

export type ConnectionSave = ReturnType<typeof useConnectionSave>;
