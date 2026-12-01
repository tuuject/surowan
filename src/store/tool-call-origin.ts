import { AsyncLocalStorage } from 'node:async_hooks';

const origins = new AsyncLocalStorage<{ invocationId: bigint; ids: ReadonlyMap<string, string> }>();

/** Carries provenance to audit inserts across the async tool execution paths of one run. */
export async function withToolCallOrigins<T>(
  invocationId: bigint,
  run: (recordOrigin: (id: string, providerId: string) => void) => Promise<T>,
): Promise<T> {
  const ids = new Map<string, string>();
  let active = true;
  const record = (id: string, providerId: string): void => {
    if (active) {
      ids.set(id, providerId);
    }
  };
  try {
    return await origins.run({ invocationId, ids }, () => run(record));
  } finally {
    active = false;
    ids.clear();
  }
}

/** Exact matching leaves derived calls (e.g. <id>:read_image) without a provider ID. */
export function providerToolCallId(invocationId: bigint, toolCallId: string): string | null {
  const current = origins.getStore();
  return current?.invocationId === invocationId ? (current.ids.get(toolCallId) ?? null) : null;
}
