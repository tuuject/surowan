import type { ModelThinkingLevel } from '@earendil-works/pi-ai';
import { eq } from 'drizzle-orm';
import type { SecretStore } from '../../platform/secrets.ts';
import type { ConfigController, ConfigErrorCode } from '../../platform/config/write.ts';
import type { RawConfig } from '../../platform/config/index.ts';
import type { AgentModelOption, AgentModelSwitcher } from '../../platform/models/switch.ts';
import type { RuntimeConfigurationStore } from '../../platform/runtime-config.ts';
import type { BucketScheduler } from '../../orchestration/scheduler/index.ts';
import type { LongTaskService } from '../../store/long-tasks/index.ts';
import type { BusinessStore } from '../../store/store.ts';
import { hostExecutionProfile } from '../../platform/host-profile.ts';
import { isHostKind } from '../../platform/im-host/identity.ts';
import { chats, conversations, invocations } from '../../store/schema/index.ts';
import { wakeFromSleep } from '../../store/sleep.ts';
import { cancelAlarm, parseAlarmId } from '../../plugins/alarm/admin.ts';
import { json, readJsonObject, redact, requiredRevision, revisionRequired } from './http.ts';
import {
  abortInvocationsLeavingModel,
  invocationsLeavingModel,
  withAgentModel,
} from '../../orchestration/model-switch.ts';
import { modelInUseBody } from './model-switch.ts';
import type { HostReadiness } from '../../orchestration/host-scope.ts';
import { type ResumeBlockReason, resumeInvocation } from '../../orchestration/invocation-queue/resume.ts';
import { parseId } from '../../store/admin-query/common.ts';
import { cancelOngoingSessions } from './operations.ts';
import { listProviderPresets, supervisedRestartEnabled } from './providers/read.ts';

/**
 * Why a resume was refused, worded for the operator who clicked it. The one
 * refusal that names a platform is `host_unavailable`, which `resumeRefusal`
 * words for the host the invocation ran on; the text here is Telegram's.
 */
const RESUME_REFUSALS: Readonly<Record<Exclude<ResumeBlockReason, 'not_found'>, string>> = {
  not_failed: 'Only a failed, aborted or outcome-unknown invocation can be resumed',
  not_latest: 'A later invocation exists in this conversation; only the latest one can be resumed',
  conversation_busy: 'This conversation already has a queued or running invocation',
  unsupported_host: 'Playground invocations retry through their Release instead',
  host_unavailable: 'Telegram is disabled or not connected, so the run could not start',
  sleeping: 'The bot is sleeping until its daily token budget resets; wake it first',
  chat_removed: 'The chat is no longer configured',
  agent_unconfigured: 'The chat has no complete agent model configuration',
  chat_paused: 'The chat is paused',
  topic_removed: 'The topic is no longer allowed for this chat',
};

/** The refusal for `reason`, naming the platform the invocation's chat is on when the reason is about it. */
function resumeRefusal(
  orm: BusinessStore['orm'],
  invocationId: bigint,
  reason: Exclude<ResumeBlockReason, 'not_found'>,
): string {
  if (reason !== 'host_unavailable') {
    return RESUME_REFUSALS[reason];
  }
  const host = orm
    .select({ hostKind: chats.hostKind })
    .from(invocations)
    .innerJoin(conversations, eq(conversations.id, invocations.conversationId))
    .innerJoin(chats, eq(chats.id, conversations.chatId))
    .where(eq(invocations.id, invocationId))
    .get()?.hostKind;
  return isHostKind(host)
    ? `${hostExecutionProfile(host).wording.platform} is disabled or not connected, so the run could not start`
    : RESUME_REFUSALS[reason];
}

/** Model reference problems are user errors; everything else is a conflict. */
const MODEL_ERROR_STATUS: Partial<Record<ConfigErrorCode, number>> = {
  unknown_provider: 400,
  unknown_model: 400,
  not_text_capable: 400,
  model_unusable: 400,
  secret_unresolved: 422,
};

export interface ControlAdminDeps {
  readonly store: BusinessStore;
  readonly configStore: RuntimeConfigurationStore;
  readonly configReloader: ConfigController | undefined;
  readonly secrets: SecretStore | undefined;
  readonly scheduler: BucketScheduler | undefined;
  readonly tasks: LongTaskService;
  readonly modelSwitcher: AgentModelSwitcher | undefined;
  readonly requestRestart: (() => void) | undefined;
  /** Live host readiness, the same question the Scheduler asks before launching. */
  readonly isHostReady: HostReadiness;
}

/**
 * The runtime controls of `/api`: session cancellation and wake, resuming a
 * failed invocation, alarm cancellation, the live model switch, provider
 * presets, restart, and the configuration reload endpoints.
 */
export function createControlAdminHandler(deps: ControlAdminDeps) {
  const { store, configStore, configReloader, secrets, scheduler, tasks, modelSwitcher, requestRestart, isHostReady } =
    deps;

  const modelState = (
    switcher: AgentModelSwitcher,
    current: AgentModelOption,
  ): {
    readonly current: {
      readonly provider: string;
      readonly model: string;
      readonly name: string;
      readonly context_window: number;
      readonly max_tokens: number;
      readonly thinking_level: ModelThinkingLevel | null;
    };
    readonly options: readonly { readonly provider: string; readonly model: string; readonly name: string }[];
  } => {
    return {
      current: {
        provider: current.provider,
        model: current.model,
        name: current.name,
        context_window: current.contextWindow,
        max_tokens: current.maxTokens,
        thinking_level: switcher.thinkingLevel() ?? null,
      },
      options: switcher.list().map((option) => ({
        provider: option.provider,
        model: option.model,
        name: option.name,
      })),
    };
  };

  const model = async (request: Request): Promise<Response | undefined> => {
    const switcher = modelSwitcher;
    const reloader = configReloader;
    if (switcher === undefined || reloader === undefined) {
      return json({ error: 'model_switch_unavailable', message: 'Runtime model switching is not wired' }, 503);
    }
    // `GET /model` was removed with the Model page: the Models page reads the
    // file view from `GET /providers` and gets the live model back from here.
    if (request.method === 'PUT') {
      const revision = requiredRevision(request);
      if (revision === null) {
        return revisionRequired();
      }
      const body = await readJsonObject(request);
      if (typeof body.provider !== 'string' || typeof body.model !== 'string') {
        return json({ error: 'invalid_model_reference', message: 'provider and model must be strings' }, 400);
      }
      if (body.abort_running !== undefined && typeof body.abort_running !== 'boolean') {
        return json({ error: 'invalid_body', message: 'abort_running must be a boolean' }, 400);
      }
      const abortRunning = body.abort_running === true;
      // Runs still on the replaced model are only stopped with consent: the
      // batch each one is answering gets no reply. The launch fence holds
      // queued work from starting between this check and the publish; without
      // it such a run would escape both the refusal and the cancellation.
      const releaseLaunches = scheduler?.fenceLaunches();
      try {
        const before = configStore.current();
        let persisted: RawConfig;
        try {
          // The write applies the whole file, including edits the panel has not
          // applied yet, so the check has to resolve the model this write will
          // actually publish.
          persisted = (await reloader.readPersisted()).config;
        } catch (error) {
          return json({ error: 'config_invalid', message: redact(secrets, error) }, 422);
        }
        const using = invocationsLeavingModel(
          store.orm,
          before.config,
          withAgentModel(persisted, body.provider, body.model),
          scheduler,
        );
        if (using.length > 0 && !abortRunning) {
          // A stale form is refused as a conflict first: confirming the stop
          // would only run into it afterwards.
          if ((await reloader.revision()) !== revision) {
            return json(
              { error: 'config_conflict', message: 'The configuration file changed; reload before editing' },
              409,
            );
          }
          return json(modelInUseBody(using.length), 409);
        }
        const result = await reloader.setAgentModel(body.provider, body.model, revision);
        // `publish_incomplete` means the hook after publication failed, not that
        // the switch stayed unwritten: the new model is already active, so a
        // confirmed stop still has to run or those batches never stop.
        const published = configStore.current().hash !== before.hash;
        const aborted =
          abortRunning && (result.ok || published)
            ? abortInvocationsLeavingModel(store.orm, configStore, scheduler, before.config)
            : 0;
        if (!result.ok) {
          const status = MODEL_ERROR_STATUS[result.code] ?? 409;
          const message = result.fileWritten
            ? `config.jsonc was updated but not applied: ${result.message}`
            : result.message;
          return json({ error: result.code, message, aborted_invocations: aborted }, status);
        }
        const currentOption = switcher.current();
        if (currentOption === undefined) {
          return json({ error: 'model_switch_unavailable', message: 'No agent model is configured' }, 409);
        }
        return json({
          ...modelState(switcher, currentOption),
          aborted_invocations: aborted,
          // The file's revision after this write, so a caller can chain its next
          // write without reading the view (and adopting someone else's change).
          revision: await reloader.revision(),
          apply: { applied: result.applied, restart_required: result.restartRequired },
          chat_thinking_resets: (result.chatThinkingResets ?? []).map(({ chatId, previous, current }) => ({
            chat_id: chatId,
            previous,
            current,
          })),
        });
      } finally {
        releaseLaunches?.();
      }
    }
    return undefined;
  };

  const restart = async (): Promise<Response> => {
    if (!supervisedRestartEnabled()) {
      return json(
        {
          error: 'restart_unsupported',
          message:
            'This deployment does not declare an external supervisor; set PLASTICWAN_SUPERVISED=1 when something restarts the process',
        },
        409,
      );
    }
    const reloader = configReloader;
    if (reloader === undefined || requestRestart === undefined) {
      return json({ error: 'restart_unavailable', message: 'Restarting is not wired' }, 503);
    }
    try {
      await reloader.readPersisted({ checkPermissions: true });
    } catch (error) {
      return json({ error: 'config_invalid', message: redact(secrets, error) }, 422);
    }
    // The response has to leave the socket before the shutdown closes it, and
    // `stop()` destroys live connections rather than draining them. Two things
    // keep the 202 intact: the adaptor writes it while resolving this promise,
    // which runs before the `setImmediate` callback, and `serve`'s shutdown only
    // reaches `admin.stop()` after `bot.stop()` has unblocked long polling. The
    // second one is a property of the caller, so `requestRestart` states it too.
    setImmediate(() => requestRestart());
    return json({ status: 'restarting' }, 202);
  };

  return {
    async handle(request: Request, segments: readonly string[], username: string): Promise<Response | undefined> {
      const route = segments.join('/');
      if (route === 'cancel-ongoing-sessions' && request.method === 'POST') {
        // Close the database side first: an aborted run releases its un-injected
        // batches, and they must already be expired by then.
        const result = cancelOngoingSessions(store.orm, new Date());
        const running = scheduler?.abortAll() ?? 0;
        scheduler?.wake();
        return json({ ...result, canceled_invocations: result.canceled_invocations + running });
      }
      if (
        segments[0] === 'invocations' &&
        segments.length === 3 &&
        segments[2] === 'resume' &&
        request.method === 'POST'
      ) {
        const source = parseId(segments[1] ?? '', 'id');
        const result = resumeInvocation(store, configStore, source, isHostReady);
        if (!result.ok) {
          return result.reason === 'not_found'
            ? json({ error: 'not_found', message: 'Invocation does not exist' }, 404)
            : json({ error: `resume_${result.reason}`, message: resumeRefusal(store.orm, source, result.reason) }, 409);
        }
        console.log(
          JSON.stringify({
            event: 'admin_invocation_resumed',
            resumed_from_invocation_id: source.toString(),
            invocation_id: result.invocationId.toString(),
            username,
            at: new Date().toISOString(),
          }),
        );
        scheduler?.wake();
        return json(
          {
            invocation_id: result.invocationId.toString(),
            bucket_id: result.bucketId.toString(),
            resumed_from_invocation_id: source.toString(),
          },
          202,
        );
      }
      if (route === 'wake' && request.method === 'POST') {
        const wasSleeping = wakeFromSleep(store.orm);
        if (wasSleeping) {
          scheduler?.wake();
        }
        return json({ status: 'awake', was_sleeping: wasSleeping });
      }
      if (segments[0] === 'alarms' && segments.length === 2 && request.method === 'DELETE') {
        const id = parseAlarmId(segments[1] ?? '');
        const result = cancelAlarm(tasks, store.orm, id, username);
        return json(result);
      }
      if (route === 'model') {
        return await model(request);
      }
      if (route === 'provider-presets' && request.method === 'GET') {
        return json({ presets: listProviderPresets() });
      }
      if (route === 'restart' && request.method === 'POST') {
        return await restart();
      }
      if (route === 'config/apply' && request.method === 'POST') {
        const reloader = configReloader;
        if (reloader === undefined) {
          return json({ error: 'config_reload_unavailable', message: 'Configuration reloading is not wired' }, 503);
        }
        const result = await reloader.reloadFromFile();
        if (!result.ok) {
          return json({ error: result.code, message: result.message }, 422);
        }
        return json({
          status: 'applied',
          applied: result.applied,
          restart_required: result.restartRequired,
          outside_serve: result.outsideServe,
          generation: result.status.generation,
          active_hash: result.status.activeHash,
          file_hash: result.status.fileHash,
        });
      }
      if (route === 'config/status' && request.method === 'GET') {
        const reloader = configReloader;
        if (reloader === undefined) {
          return json({ error: 'config_reload_unavailable', message: 'Configuration reloading is not wired' }, 503);
        }
        const status = reloader.status();
        return json({
          generation: status.generation,
          active_hash: status.activeHash,
          file_hash: status.fileHash,
          restart_required: status.restartRequired,
          last_error: status.lastError,
        });
      }
      return undefined;
    },
  };
}
