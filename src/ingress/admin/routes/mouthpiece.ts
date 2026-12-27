import { json, readJsonObject } from '../../../admin-api/http.ts';
import type { RuntimeConfigurationStore } from '../../../platform/runtime-config.ts';
import type { SecretStore } from '../../../platform/secrets.ts';
import type { BusinessStore } from '../../../store/store.ts';
import type { InFlightWork } from '../in-flight.ts';
import { draftMouthpiece, MOUTHPIECE_BODY_MAX_BYTES, parseDraftBody } from '../mouthpiece.ts';

/** Drafts are slow, billed calls; a small cap keeps one caller from stacking them. */
const MAX_CONCURRENT_DRAFTS = 3;

export interface MouthpieceAdminDeps {
  readonly store: BusinessStore;
  readonly configStore: RuntimeConfigurationStore;
  readonly secrets: SecretStore | undefined;
  readonly inFlight: InFlightWork;
}

/**
 * `/api/mouthpiece*` — drafts in the bot's persona voice for the operator to
 * publish by hand. The one route is a billed POST that writes no business
 * data: it reads the active configuration, calls the global agent model once
 * and audits that call. It needs no `telegram` section and no Scheduler.
 */
export function createMouthpieceAdminHandler(deps: MouthpieceAdminDeps) {
  const { store, configStore, secrets, inFlight } = deps;
  let runningDrafts = 0;

  return {
    async handle(request: Request, segments: readonly string[]): Promise<Response | undefined> {
      if (segments[0] !== 'mouthpiece') {
        return undefined;
      }
      if (segments.length !== 2 || segments[1] !== 'drafts') {
        return json({ error: 'not_found', message: 'Unknown mouthpiece route' }, 404);
      }
      if (request.method !== 'POST') {
        return json({ error: 'method_not_allowed', message: 'Use POST to request a draft' }, 405);
      }
      const input = parseDraftBody(await readJsonObject(request, MOUTHPIECE_BODY_MAX_BYTES));
      if (inFlight.signal.aborted) {
        return json({ error: 'server_stopping', message: 'Admin server is stopping' }, 503);
      }
      if (runningDrafts >= MAX_CONCURRENT_DRAFTS) {
        return json({ error: 'mouthpiece_busy', message: 'Three mouthpiece drafts are already running' }, 429);
      }
      // One snapshot for the whole draft: the prompt, the model and the
      // registry all come from the same configuration generation.
      const draft = draftMouthpiece(
        { store, snapshot: configStore.current(), secrets },
        input,
        AbortSignal.any([request.signal, inFlight.signal]),
      );
      runningDrafts += 1;
      try {
        return json(await inFlight.track(draft));
      } finally {
        runningDrafts -= 1;
      }
    },
  };
}
