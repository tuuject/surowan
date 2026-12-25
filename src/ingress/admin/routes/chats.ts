import { CONFIG_WRITE_STATUS, readConfigFile } from '../../../admin-api/config-file.ts';
import { json, readJsonObject, requiredRevision, revisionRequired } from '../../../admin-api/http.ts';
import type { MemoBlobStore } from '../../../context/memo-pad/blobs.ts';
import {
  abortInvocationsLeavingModel,
  invocationsLeavingModel,
  withChatModel,
} from '../../../orchestration/model-switch.ts';
import type { BucketScheduler } from '../../../orchestration/scheduler/index.ts';
import type { ConfigController, ConfigEdit } from '../../../platform/config/write.ts';
import type { HostKind } from '../../../platform/im-host/identity.ts';
import type { RuntimeConfiguration, RuntimeConfigurationStore } from '../../../platform/runtime-config.ts';
import type { SecretStore } from '../../../platform/secrets.ts';
import type { SearchProviderRule } from '../../../platform/web-search.ts';
import { AdminQueryError } from '../../../store/admin-query/common.ts';
import { DEFAULT_ADMIN_HOST, parseHostChatIdOr, parseHostFilter } from '../../../store/admin-query/hosts.ts';
import type { BusinessStore } from '../../../store/store.ts';
import { chatStillAuthorized, deleteChatData, runningInvocationIdsForChat } from '../chat/data.ts';
import {
  type ConfiguredChatId,
  createChat,
  deleteChat,
  parseChatId,
  parseChatSettings,
  parseConfiguredChatId,
  parseCreateChat,
  parseGroupMemory,
  parseProactiveReply,
  updateChat,
  updateChatGroupMemory,
  updateChatProactiveReply,
} from '../chat/index.ts';
import { listChats } from '../chat/list.ts';
import { parseChatMcpBody, updateChatMcp } from '../chat/mcp.ts';
import { parseParticipation, updateChatParticipation } from '../chat/participation.ts';
import { parseChatPatchBody } from '../chat/patch.ts';
import { parseChatDecisionGateBody, updateChatDecisionGate } from '../decision-gate/index.ts';
import { CHAT_PATCH_BODY_MAX_BYTES, PARTICIPATION_BODY_MAX_BYTES } from '../http.ts';
import { modelInUseBody } from '../model-switch.ts';

export interface ChatsAdminDeps {
  readonly store: BusinessStore;
  readonly configStore: RuntimeConfigurationStore;
  readonly configReloader: ConfigController | undefined;
  readonly secrets: SecretStore | undefined;
  readonly memoBlobs: MemoBlobStore;
  readonly scheduler?: BucketScheduler;
  /** The deployment's registered search providers, for MCP candidate validation. */
  readonly searchProviders: readonly SearchProviderRule[];
}

/** `/api/chats*` — the Chat list and the per-Chat settings writes. */
export function createChatsAdminHandler(deps: ChatsAdminDeps) {
  const { store, configStore, configReloader, secrets, memoBlobs, scheduler } = deps;

  const chatsView = async (reloader: ConfigController, host: HostKind) => {
    const { loaded, revision } = await readConfigFile(reloader, secrets);
    return listChats(
      loaded.fileConfig,
      configStore.current().config,
      store,
      revision,
      reloader.status().restartRequired,
      host,
    );
  };

  /** The sub-routes only Telegram has: a Discord channel has no proactive replies and no entry gate. */
  const telegramOnly = (host: HostKind, what: string): void => {
    if (host !== 'telegram') {
      throw new AdminQueryError('invalid_host', `${what} is only available for Telegram chats`);
    }
  };

  const writeChats = async (
    request: Request,
    segments: readonly string[],
    fence: { release: (() => void) | undefined },
  ): Promise<Response> => {
    const reloader = configReloader;
    if (reloader === undefined) {
      return json({ error: 'chats_unavailable', message: 'Chat management is not wired' }, 503);
    }
    // Which host's chats this request means: Telegram's unless `?host=` names another, as it was
    // before a second host existed. The chat id in the path belongs to that host.
    const host = parseHostFilter(new URL(request.url).searchParams.get('host')) ?? DEFAULT_ADMIN_HOST;
    if (request.method === 'GET' && segments.length === 1) {
      return json(await chatsView(reloader, host));
    }
    if (
      !(
        (request.method === 'POST' && segments.length === 1) ||
        (request.method === 'PATCH' && segments.length === 2) ||
        ((request.method === 'PUT' || request.method === 'DELETE') && segments.length === 2) ||
        (request.method === 'PUT' && segments.length === 3 && segments[2] === 'participation') ||
        (request.method === 'PUT' && segments.length === 3 && segments[2] === 'decision-gate') ||
        (request.method === 'PUT' && segments.length === 3 && segments[2] === 'group-memory') ||
        (request.method === 'PUT' && segments.length === 3 && segments[2] === 'proactive-reply') ||
        (request.method === 'PUT' && segments.length === 3 && segments[2] === 'mcp')
      )
    ) {
      return json({ error: 'method_not_allowed', message: 'Unsupported Chat operation' }, 405);
    }
    const revision = requiredRevision(request);
    if (revision === null) {
      return revisionRequired();
    }
    const { loaded, revision: currentRevision } = await readConfigFile(reloader, secrets);
    if (revision !== currentRevision) {
      return json({ error: 'config_conflict', message: 'The configuration file changed; reload before editing' }, 409);
    }
    // The chat a DELETE removes, as the id its host knows it by.
    const deleting =
      request.method === 'DELETE'
        ? { host, hostChatId: BigInt(parseConfiguredChatId(host, segments[1] ?? '')) }
        : undefined;
    let edits: readonly ConfigEdit[];
    // Set when the admin agreed to stop the runs this write leaves on the
    // Chat's old model.
    let switchedFrom: { readonly before: RuntimeConfiguration; readonly chatId: ConfiguredChatId } | undefined;
    if (request.method === 'POST') {
      edits = createChat(loaded.fileConfig, host, parseCreateChat(await readJsonObject(request), host));
    } else if (request.method === 'PATCH') {
      // The combined write: parse every part first, then collect all edits, so a
      // part that is invalid, a revision conflict or a `model_in_use` refusal
      // leaves the file untouched. Each part reuses the single-route parser.
      const patch = parseChatPatchBody(await readJsonObject(request, CHAT_PATCH_BODY_MAX_BYTES), host);
      const id = parseConfiguredChatId(host, segments[1] ?? '');
      const collected: ConfigEdit[] = [];
      if (patch.settings !== undefined) {
        collected.push(...updateChat(loaded.fileConfig, host, id, patch.settings));
      }
      if (patch.participation !== undefined) {
        collected.push(...updateChatParticipation(loaded.fileConfig, host, id, patch.participation));
      }
      if (patch.decision_gate !== undefined) {
        telegramOnly(host, 'The entry gate');
        collected.push(
          ...updateChatDecisionGate(loaded.fileConfig, parseChatId(segments[1] ?? ''), patch.decision_gate),
        );
      }
      if (patch.proactive_reply !== undefined) {
        telegramOnly(host, 'Proactive replies');
        collected.push(
          ...updateChatProactiveReply(loaded.fileConfig, parseChatId(segments[1] ?? ''), patch.proactive_reply),
        );
      }
      if (patch.group_memory !== undefined) {
        collected.push(
          ...updateChatGroupMemory(
            loaded.fileConfig,
            host,
            parseHostChatIdOr(host, segments[1] ?? '', 'chat_id', (value) => BigInt(parseChatId(value))),
            patch.group_memory,
          ),
        );
      }
      if (patch.mcp !== undefined) {
        collected.push(...updateChatMcp(loaded.fileConfig, host, id, patch.mcp, deps.searchProviders));
      }
      // Every part is valid now: a `model_in_use` refusal is only reported once
      // nothing else in the request is already rejected.
      if (patch.settings !== undefined) {
        // Held until the outer wrapper's `finally`, so a preflight that throws
        // still releases it.
        fence.release = scheduler?.fenceLaunches();
        const before = configStore.current();
        // The write applies the whole file, so a pending edit to the global
        // model already decides what inheriting this Chat runs on. Resolve the
        // candidate that will be published, not the active configuration.
        const using = invocationsLeavingModel(
          store.orm,
          before.config,
          withChatModel(loaded.config, id, patch.settings.provider, patch.settings.model),
          scheduler,
          { configuredChatId: id },
        );
        if (using.length > 0 && patch.abort_running !== true) {
          return json(modelInUseBody(using.length), 409);
        }
        if (patch.abort_running === true) {
          switchedFrom = { before, chatId: id };
        }
      }
      edits = collected;
    } else if (request.method === 'PUT' && segments[2] === 'group-memory') {
      // The id has to be a chat id of the host `?host=` names. A Telegram client keeps the grammar
      // and the messages it always had; a Snowflake is read as one, exactly.
      edits = updateChatGroupMemory(
        loaded.fileConfig,
        host,
        parseHostChatIdOr(host, segments[1] ?? '', 'chat_id', (value) => BigInt(parseChatId(value))),
        parseGroupMemory(await readJsonObject(request)),
      );
    } else if (request.method === 'PUT' && (segments[2] === 'decision-gate' || segments[2] === 'proactive-reply')) {
      // Telegram-only routes: the host is judged before the id, so a Discord request is the
      // wrong host rather than a Snowflake-shaped misuse of a Telegram id.
      telegramOnly(host, segments[2] === 'decision-gate' ? 'The entry gate' : 'Proactive replies');
      const chatId = parseChatId(segments[1] ?? '');
      edits =
        segments[2] === 'decision-gate'
          ? updateChatDecisionGate(loaded.fileConfig, chatId, parseChatDecisionGateBody(await readJsonObject(request)))
          : updateChatProactiveReply(loaded.fileConfig, chatId, parseProactiveReply(await readJsonObject(request)));
    } else {
      const id = parseConfiguredChatId(host, segments[1] ?? '');
      if (request.method === 'DELETE') {
        edits = deleteChat(loaded.fileConfig, host, id);
      } else if (segments[2] === 'participation') {
        edits = updateChatParticipation(
          loaded.fileConfig,
          host,
          id,
          parseParticipation(await readJsonObject(request, PARTICIPATION_BODY_MAX_BYTES), host),
        );
      } else if (segments[2] === 'mcp') {
        edits = updateChatMcp(
          loaded.fileConfig,
          host,
          id,
          parseChatMcpBody(await readJsonObject(request)),
          deps.searchProviders,
        );
      } else {
        const body = parseChatSettings(await readJsonObject(request), host);
        edits = updateChat(loaded.fileConfig, host, id, body);
        const before = configStore.current();
        // The write applies the whole file, so a pending edit to the global
        // model already decides what inheriting this Chat runs on. Resolve the
        // candidate that will be published, not the active configuration.
        const using = invocationsLeavingModel(
          store.orm,
          before.config,
          withChatModel(loaded.config, id, body.provider, body.model),
          scheduler,
          { configuredChatId: id },
        );
        if (using.length > 0 && body.abort_running !== true) {
          return json(modelInUseBody(using.length), 409);
        }
        if (body.abort_running === true) {
          switchedFrom = { before, chatId: id };
        }
      }
    }
    // The revision pins the ID-to-array-index mapping even if another writer reorders the file.
    const result = await reloader.writeAndApply(edits, revision);
    // `publish_incomplete` means the hook after publication failed: the new
    // configuration is already active, so a confirmed stop still has to run.
    const published = switchedFrom !== undefined && configStore.current().hash !== switchedFrom.before.hash;
    const aborted =
      switchedFrom === undefined || (!result.ok && !published)
        ? 0
        : abortInvocationsLeavingModel(store.orm, configStore, scheduler, switchedFrom.before.config, {
            configuredChatId: switchedFrom.chatId,
          });
    if (!result.ok) {
      const message = result.fileWritten
        ? `config.jsonc was updated but not applied: ${result.message}`
        : result.message;
      return json(
        {
          error: result.code,
          message,
          aborted_invocations: aborted,
          ...(result.fileWritten ? { file_written: true } : {}),
        },
        CONFIG_WRITE_STATUS[result.code] ?? 409,
      );
    }
    if (deleting !== undefined) {
      const stillAuthorized = () =>
        chatStillAuthorized(store, configStore.current().config, deleting.host, deleting.hostChatId);
      if (stillAuthorized()) {
        return json(
          {
            error: 'chat_still_authorized',
            message: 'A migration alias is still configured; stored data was retained',
          },
          409,
        );
      }
      // Publication closes admission first. Include runs that started while
      // writeAndApply was preparing the next configuration, not a pre-write snapshot.
      const running = runningInvocationIdsForChat(store, deleting.host, deleting.hostChatId);
      scheduler?.abortInvocations(running, 'chat_removed');
      const settled = scheduler === undefined ? running.length === 0 : await scheduler.waitForInvocations(running);
      // Another writer may have restored this Chat while handlers unwound.
      // This check and the row deletion below have no asynchronous gap.
      if (stillAuthorized()) {
        return json(
          {
            error: 'chat_still_authorized',
            message: 'A migration alias is still configured; stored data was retained',
          },
          409,
        );
      }
      if (!settled || runningInvocationIdsForChat(store, deleting.host, deleting.hostChatId).length > 0) {
        return json(
          {
            error: 'chat_delete_pending',
            message:
              'Chat removed from configuration; active work is still stopping. Data was retained. Reload and retry DELETE.',
          },
          409,
        );
      }
      await deleteChatData(store, memoBlobs, deleting.host, deleting.hostChatId);
    }
    return json({
      ...(await chatsView(reloader, host)),
      aborted_invocations: aborted,
      apply: {
        applied: result.applied,
        restart_required: result.restartRequired,
        outside_serve: result.outsideServe,
      },
    });
  };

  /**
   * A Chat settings write publishes a model change inside `writeAndApply`. The
   * fence is held from before its preflight until the confirmed cancellation
   * ran, so a queued run cannot start on the old model in that interval and
   * escape both the refusal and the stop.
   */
  const chats = async (request: Request, segments: readonly string[]): Promise<Response> => {
    // One holder for the whole request: the single PUT fences up front, a
    // combined PATCH fences inside `writeChats` after its body is parsed and
    // only when it carries `settings`. The `finally` releases whichever was
    // taken, so a preflight that throws never leaks the fence.
    const fence: { release: (() => void) | undefined } = { release: undefined };
    if (request.method === 'PUT' && segments.length === 2) {
      fence.release = scheduler?.fenceLaunches();
    }
    try {
      return await writeChats(request, segments, fence);
    } finally {
      fence.release?.();
    }
  };

  return {
    async handle(request: Request, segments: readonly string[]): Promise<Response | undefined> {
      if (segments[0] === 'chats') {
        return await chats(request, segments);
      }
      return undefined;
    },
  };
}
