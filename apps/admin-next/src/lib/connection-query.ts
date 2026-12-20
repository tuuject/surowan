import type { QueryFunctionContext } from '@tanstack/react-query';
import { type DiscordView, getDiscord } from './api/discord.ts';
import { getTelegram, type TelegramView } from './api/telegram.ts';

/** Connection reads should fail into the recovery UI rather than hold a form locked forever. */
export const CONNECTION_READ_TIMEOUT_MS = 15_000;
const READ_TIMED_OUT = 'Reading the connection settings timed out';

async function withDeadline<T>(request: (signal: AbortSignal) => Promise<T>, signal: AbortSignal): Promise<T> {
  const controller = new AbortController();
  let timedOut = false;
  const abortFromParent = () => controller.abort(signal.reason);
  if (signal.aborted) {
    abortFromParent();
  } else {
    signal.addEventListener('abort', abortFromParent, { once: true });
  }
  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, CONNECTION_READ_TIMEOUT_MS);
  try {
    return await request(controller.signal);
  } catch (error) {
    if (timedOut) {
      throw new Error(READ_TIMED_OUT);
    }
    throw error;
  } finally {
    clearTimeout(timer);
    signal.removeEventListener('abort', abortFromParent);
  }
}

export function fetchTelegramConnection({ signal }: Pick<QueryFunctionContext, 'signal'>): Promise<TelegramView> {
  return withDeadline(getTelegram, signal);
}

export function fetchDiscordConnection({ signal }: Pick<QueryFunctionContext, 'signal'>): Promise<DiscordView> {
  return withDeadline(getDiscord, signal);
}
