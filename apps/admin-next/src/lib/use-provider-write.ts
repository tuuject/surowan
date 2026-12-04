import { useQueryClient } from '@tanstack/react-query';
import { toast } from '@/lib/toast.ts';
import type { ModelApplySummary } from './api/models.ts';
import { applyFeedback } from './model-manager.ts';
import {
  CHATS_KEY,
  configStatusQuery,
  decisionGateQuery,
  developerQuery,
  discordQuery,
  harnessQuery,
  mcpServersQuery,
  providersQuery,
  telegramQuery,
} from './queries.ts';

export interface ProviderWriteFeedback {
  /** Config-backed views share one revision and must be invalidated together. */
  readonly refresh: () => void;
  /**
   * Reports what actually happened: applied, or saved but waiting for a restart.
   * `note` adds what the write changed on its own, such as a reset level.
   */
  readonly succeeded: (apply: ModelApplySummary, note?: string) => void;
  /** Refresh even on errors: a failed apply may already have written the file. */
  readonly failed: (error: unknown) => void;
}

export function useProviderWrite(): ProviderWriteFeedback {
  const queryClient = useQueryClient();
  const refresh = (): void => {
    void queryClient.invalidateQueries({ queryKey: providersQuery.queryKey });
    void queryClient.invalidateQueries({ queryKey: CHATS_KEY });
    void queryClient.invalidateQueries({ queryKey: configStatusQuery.queryKey });
    void queryClient.invalidateQueries({ queryKey: developerQuery.queryKey });
    void queryClient.invalidateQueries({ queryKey: harnessQuery.queryKey });
    void queryClient.invalidateQueries({ queryKey: telegramQuery.queryKey });
    void queryClient.invalidateQueries({ queryKey: discordQuery.queryKey });
    void queryClient.invalidateQueries({ queryKey: mcpServersQuery.queryKey });
    void queryClient.invalidateQueries({ queryKey: decisionGateQuery.queryKey });
  };
  return {
    refresh,
    succeeded: (apply, note) => {
      const feedback = applyFeedback(apply);
      toast.success(feedback.title, {
        description: note === undefined ? feedback.description : `${feedback.description}. ${note}`,
      });
      refresh();
    },
    failed: refresh,
  };
}
