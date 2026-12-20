import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useRef, useState } from 'react';
import type { ConnectionPatch } from './api/connection.ts';
import { ApiError } from './api/core.ts';
import { type DiscordUpdateResponse, type DiscordView, getDiscord, patchDiscord } from './api/discord.ts';
import { getTelegram, patchTelegram, type TelegramUpdateResponse, type TelegramView } from './api/telegram.ts';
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

/**
 * One save mutation for a whole connection page. It lives above the form so a
 * failed apply's message survives re-renders, and the request patch (which can
 * carry a plaintext token) travels through a ref rather than mutation variables;
 * the mutation cache only ever holds the revision metadata. A successful write
 * publishes the returned view, refreshes the derived views the page affects,
 * and announces the apply once.
 */
export function useConnectionSave(host: ChatHost) {
  const queryClient = useQueryClient();
  const write = useProviderWrite();
  const [saved, setSaved] = useState<SavedConnection | null>(null);
  const [committed, setCommitted] = useState<CommittedConnection | null>(null);
  const pendingPatch = useRef<ConnectionPatch | null>(null);
  const queryKey = host === 'telegram' ? telegramQuery.queryKey : discordQuery.queryKey;

  const fetchLatest = async (): Promise<TelegramView | DiscordView | undefined> => {
    try {
      const fresh = await queryClient.fetchQuery<TelegramView | DiscordView>({
        queryKey,
        queryFn: () => (host === 'telegram' ? getTelegram() : getDiscord()),
        staleTime: 0,
      });
      queryClient.setQueryData(queryKey, fresh);
      return fresh;
    } catch {
      return undefined;
    }
  };

  const mutation = useMutation<ConnectionResult, Error, SafeSaveVariables>({
    mutationFn: ({ revision }) => {
      const patch = pendingPatch.current;
      pendingPatch.current = null;
      if (patch === null) {
        return Promise.reject(new Error('Connection patch was not prepared'));
      }
      return host === 'telegram' ? patchTelegram(patch, revision) : patchDiscord(patch, revision);
    },
    gcTime: 0,
    onSuccess: (result, variables) => {
      const view = stripApply(result);
      queryClient.setQueryData(queryKey, view);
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
      if (isFileWrittenError(error)) {
        void fetchLatest().then((fresh) => {
          if (fresh === undefined) {
            return;
          }
          setCommitted((previous) => ({
            id: (previous?.id ?? 0) + 1,
            view: fresh,
            supersededRevision: variables.revision,
          }));
        });
      }
    },
  });

  const mutate = (input: ConnectionSaveInput, options?: Parameters<typeof mutation.mutate>[1]) => {
    pendingPatch.current = input.patch;
    return mutation.mutate({ revision: input.revision, supersededRevision: input.supersededRevision }, options);
  };

  return { ...mutation, mutate, saved, committed, reloadLatest: fetchLatest };
}

export type ConnectionSave = ReturnType<typeof useConnectionSave>;
