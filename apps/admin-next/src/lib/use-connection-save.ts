import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import type { ConnectionPatch } from './api/connection.ts';
import { type DiscordUpdateResponse, patchDiscord } from './api/discord.ts';
import { patchTelegram, type TelegramUpdateResponse } from './api/telegram.ts';
import type { ChatHost } from './host.ts';
import { configStatusQuery, discordQuery, keychainQuery, overviewQuery, telegramQuery } from './queries.ts';
import { useProviderWrite } from './use-provider-write.ts';

export interface ConnectionSaveInput {
  readonly patch: ConnectionPatch;
  readonly revision: string;
  /** The view revision rendered when the save started; its stale props are ignored after success. */
  readonly supersededRevision: string;
}

export interface SavedConnection {
  readonly id: number;
  readonly view: TelegramUpdateResponse | DiscordUpdateResponse;
  readonly supersededRevision: string;
}

type ConnectionResult = TelegramUpdateResponse | DiscordUpdateResponse;

function stripApply(result: ConnectionResult): TelegramUpdateResponse | DiscordUpdateResponse {
  const { apply: _apply, ...view } = result;
  return view as TelegramUpdateResponse | DiscordUpdateResponse;
}

/**
 * One save mutation for a whole connection page. It lives above the form so a
 * failed apply's message survives re-renders, and the request variables (which
 * can carry a plaintext token) are dropped from the mutation cache immediately
 * (`gcTime: 0`). A successful write publishes the returned view, refreshes the
 * derived views the page affects, and announces the apply once.
 */
export function useConnectionSave(host: ChatHost) {
  const queryClient = useQueryClient();
  const write = useProviderWrite();
  const [saved, setSaved] = useState<SavedConnection | null>(null);
  const queryKey = host === 'telegram' ? telegramQuery.queryKey : discordQuery.queryKey;
  const mutation = useMutation<ConnectionResult, Error, ConnectionSaveInput>({
    mutationFn: ({ patch, revision }) =>
      host === 'telegram' ? patchTelegram(patch, revision) : patchDiscord(patch, revision),
    gcTime: 0,
    onSuccess: (result, variables) => {
      const view = stripApply(result);
      queryClient.setQueryData(queryKey, view as TelegramUpdateResponse | DiscordUpdateResponse);
      setSaved((previous) => ({
        id: (previous?.id ?? 0) + 1,
        view: result,
        supersededRevision: variables.supersededRevision,
      }));
      void Promise.all([
        queryClient.invalidateQueries({ queryKey: keychainQuery.queryKey }),
        queryClient.invalidateQueries({ queryKey: ['warnings'] }),
        queryClient.invalidateQueries({ queryKey: overviewQuery.queryKey }),
        queryClient.invalidateQueries({ queryKey: configStatusQuery.queryKey }),
      ]);
      write.succeeded(result.apply);
    },
    onError: (error) => {
      // Refresh even on failure: a failed apply may already have written the
      // file, and a conflict needs the latest snapshot for "Discard changes".
      write.failed(error);
      void queryClient.invalidateQueries({ queryKey: keychainQuery.queryKey });
    },
  });
  return { ...mutation, saved };
}

export type ConnectionSave = ReturnType<typeof useConnectionSave>;
