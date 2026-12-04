import { getSupportedThinkingLevels, type ModelThinkingLevel } from '@earendil-works/pi-ai';
import type { AgentSettings, ChatConfigEntry, ChatConfigRef, RawConfig } from '../../platform/config/index.ts';
import { configuredChatPath, resolveChatConfig } from '../../platform/config/index.ts';
import { completeAgentSettings, resolveAgentSettings } from '../../platform/config/resolve.ts';
import type { BotCommandConfigWriter, ConfiguredChatTarget } from '../../platform/config/write.ts';
import { hostExecutionProfile } from '../../platform/host-profile.ts';
import { modelDisplayLabel } from '../../platform/models/label.ts';
import type { AgentModelOption, AgentModelSwitcher } from '../../platform/models/switch.ts';
import type { RuntimeConfigurationStore } from '../../platform/runtime-config.ts';
import { isThinkingLevel } from '../../platform/thinking-levels.ts';
import type { BusinessStore } from '../../store/store.ts';
import { abortInvocationsLeavingModel } from '../model-switch.ts';
import type { BucketScheduler } from '../scheduler/index.ts';
import { botCommandEntry, hostOffers } from './catalog.ts';
import type { CommandSender } from './index.ts';

export interface BotCommandConfigDeps {
  readonly store: BusinessStore;
  readonly configStore: RuntimeConfigurationStore;
  readonly modelSwitcher: AgentModelSwitcher | undefined;
  readonly configReloader: BotCommandConfigWriter | undefined;
  /** `/model` stops the runs of the Chat still on the model it replaces. */
  readonly scheduler: Pick<BucketScheduler, 'abortInvocations' | 'wake' | 'invocationSnapshot' | 'invocationStopping'>;
}

const MODEL_PAGE_SIZE = 20;

/** What a member is told when a configuration command could not be applied and the detail is for the operator alone. */
export const CONFIG_FAILED_REPLY = '配置未能应用，详情已记入运维日志。';

/**
 * A configuration command that failed on a host whose replies are seen by the
 * whole channel. The reason (a file path, another chat's id, a prompt location)
 * is the operator's to read; `BotCommandService` logs it and answers with
 * {@link CONFIG_FAILED_REPLY}.
 */
export class CommandConfigFailure extends Error {
  constructor(operatorDetail: string) {
    super(operatorDetail);
    this.name = 'CommandConfigFailure';
  }
}

/** Whether this host's command replies may carry configuration detail. */
function detailedReplies(host: ChatConfigRef['hostKind']): boolean {
  return hostExecutionProfile(host).commandWording.configReplies === 'detailed';
}

/**
 * The reply of a configuration write that failed. A host that keeps detail from
 * the channel reports the failure as a generic one and gives the detail to the
 * operator's log; the others reply with `detailed`, exactly as before.
 */
function failedWrite(ref: ChatConfigRef, detailed: string, operatorDetail: string): string {
  if (detailedReplies(ref.hostKind)) {
    return detailed;
  }
  throw new CommandConfigFailure(operatorDetail);
}

/**
 * The entry the config writer addresses: the Chat's own host section and its id
 * as that section spells it. The writer edits that section and no other.
 */
function writeTarget(ref: ChatConfigRef, chat: ChatConfigEntry): ConfiguredChatTarget {
  return { hostKind: ref.hostKind, configuredChatId: chat.id };
}

/** What chat-scoped `/model` itself writes; any other applied path came from the file. */
function switchPaths(chat: ConfiguredChatTarget): ReadonlySet<string> {
  const entry = configuredChatPath(chat.hostKind, chat.configuredChatId);
  return new Set([`${entry}.provider`, `${entry}.model`, `${entry}.thinking_level`]);
}

// The one command that may run in a chat the allowlist does not yet name:
// ingestion passes it through for admins precisely so it can extend the
// allowlist itself. The entry is appended to `telegram.chats` as `{ id }` and
// hot-applied, so the chat joins the normal ingestion path without a restart.
export async function allowlistChat(deps: BotCommandConfigDeps, ref: ChatConfigRef): Promise<string> {
  // The writer below adds a numeric Telegram entry. The service already refuses a
  // host the catalog does not list, but a Discord reference must never reach the
  // number conversion, whoever dispatches this.
  if (!hostOffers(botCommandEntry('allowlist'), ref.hostKind)) {
    return '该命令在当前平台不可用。';
  }
  if (resolveChatConfig(deps.configStore.current().config, deps.store.orm, ref) !== undefined) {
    return '本群已在白名单中。';
  }
  const reloader = deps.configReloader;
  if (reloader === undefined) {
    return '运行时配置应用不可用。';
  }
  const chatId = ref.hostChatId === null ? Number.NaN : Number(ref.hostChatId);
  if (!Number.isSafeInteger(chatId) || chatId === 0) {
    return `无效的 Chat ID: ${ref.hostChatId?.toString() ?? 'null'}`;
  }
  const result = await reloader.addChat(chatId);
  if (!result.ok) {
    return result.fileWritten
      ? `已写入 config.jsonc，但应用失败: ${result.message}`
      : `加入白名单失败: ${result.message}`;
  }
  const lines = ['已将本群加入白名单，配置已立即生效。'];
  if (result.restartRequired.length > 0) {
    lines.push(`另有 ${result.restartRequired.length} 项配置需要重启后生效。`);
  }
  return lines.join('\n');
}

export async function setSelfIgnored(
  deps: BotCommandConfigDeps,
  ref: ChatConfigRef,
  sender: CommandSender | null,
  ignored: boolean,
): Promise<string> {
  if (sender === null) {
    return '无法识别发送者，请使用个人账号发送命令。';
  }
  const reloader = deps.configReloader;
  if (reloader === undefined) {
    return '运行时配置应用不可用。';
  }
  const chat = resolveChatConfig(deps.configStore.current().config, deps.store.orm, ref);
  if (chat === undefined) {
    return '本 Chat 未在配置中找到。';
  }
  const target = writeTarget(ref, chat);
  const result = await reloader.setChatUserIgnored(target, sender.id, ignored);
  if (!result.ok) {
    return failedWrite(
      ref,
      result.fileWritten ? `已写入 config.jsonc，但应用失败: ${result.message}` : `更新忽略名单失败: ${result.message}`,
      result.message,
    );
  }
  const lines = [
    ignored
      ? '已忽略你在本 Chat 的消息，配置已立即生效。发送 /unignoreme 可恢复。'
      : '已恢复接收你在本 Chat 的消息，配置已立即生效。',
  ];
  const written = `${configuredChatPath(target.hostKind, target.configuredChatId)}.ignored_user_ids`;
  const other = result.applied.filter((path) => path !== written);
  if (other.length > 0) {
    lines.push(otherChangesLine(ref.hostKind, other));
  }
  if (result.restartRequired.length > 0) {
    lines.push(`另有 ${result.restartRequired.length} 项配置需要重启后生效。`);
  }
  return lines.join('\n');
}

/**
 * The line that says the same apply carried other changes in from the file.
 * The paths name other chats, sections and prompt files, so a host whose replies
 * the whole channel reads gets the number alone.
 */
function otherChangesLine(host: ChatConfigRef['hostKind'], other: readonly string[]): string {
  return detailedReplies(host)
    ? `同时应用了配置文件中的其它修改: ${other.join(', ')}`
    : `同时应用了配置文件中的其它 ${other.length} 项修改。`;
}

/**
 * `/model`: list the text models, or switch this Chat's override (`default`
 * removes it). A switch takes effect at once: once the file is applied, runs of
 * this Chat still on the replaced model are stopped, without asking — the
 * command is the admin's decision. The batch they were answering gets no reply;
 * later messages go to the new model.
 */
export async function switchChatModel(
  deps: BotCommandConfigDeps,
  argument: string | undefined,
  ref: ChatConfigRef,
): Promise<string> {
  const switcher = deps.modelSwitcher;
  const reloader = deps.configReloader;
  if (switcher === undefined || reloader === undefined) {
    return '运行时模型切换不可用。';
  }
  const before = deps.configStore.current();
  const config = before.config;
  const chatConfig = resolveChatConfig(config, deps.store.orm, ref);
  if (chatConfig === undefined) {
    return '本 Chat 未在配置中找到。';
  }
  const chatTarget = writeTarget(ref, chatConfig);
  const effective = resolveAgentSettings(config, chatConfig);
  const options = switcher.list();

  if (argument === undefined) {
    return modelMenu(config, 1, options, effective, chatConfig);
  }

  const pageMatch = /^page\s+(\d+)$/.exec(argument);
  if (pageMatch !== null) {
    const page = Number.parseInt(pageMatch[1] ?? '', 10);
    const pageCount = Math.max(1, Math.ceil(options.length / MODEL_PAGE_SIZE));
    if (!Number.isSafeInteger(page) || page < 1 || page > pageCount) {
      return `无效页码。${modelMenu(config, 1, options, effective, chatConfig)}`;
    }
    return modelMenu(config, page, options, effective, chatConfig);
  }
  const reset = argument === 'default';
  const index = /^\d+$/.test(argument) ? Number.parseInt(argument, 10) : NaN;
  const option = options[index - 1];
  if (!reset && option === undefined) {
    return `无效序号。${modelMenu(config, 1, options, effective, chatConfig)}`;
  }
  const result =
    option === undefined
      ? await reloader.resetChatModel(chatTarget)
      : await reloader.setChatModel(chatTarget, option.provider, option.model);
  // `publish_incomplete` means the hook after publication failed: the Chat's
  // new model is already active, so the runs on the old one still stop.
  const published = deps.configStore.current().hash !== before.hash;
  const aborted = published
    ? abortInvocationsLeavingModel(deps.store.orm, deps.configStore, deps.scheduler, config, {
        configuredChatId: chatTarget.configuredChatId,
      })
    : 0;
  const stopped = aborted > 0 ? `已终止 ${aborted} 个仍在使用旧模型的会话，它们正在处理的消息不会再得到回复。` : null;
  if (!result.ok) {
    const failure = result.fileWritten
      ? `已写入 config.jsonc，但应用失败: ${result.message}`
      : `${reset ? '恢复' : '切换'}失败: ${result.message}`;
    return failedWrite(ref, stopped === null ? failure : `${failure}\n${stopped}`, result.message);
  }
  const current = deps.configStore.current().config;
  const settings = resolveAgentSettings(current, resolveChatConfig(current, deps.store.orm, ref));
  const active = completeAgentSettings(settings);
  const target = active === undefined ? '未配置' : modelDisplayLabel(current, active.provider, active.model);
  const paths = switchPaths(chatTarget);
  const lines = reset
    ? [`已清除本群模型覆盖，跟随全局 ${target}，已立即生效。`]
    : [
        `已为本群切换: ${target}，已写入 config.jsonc 并立即生效。`,
        `思考强度已重置为该模型最弱的一档: ${settings.thinking_level ?? '未配置'}`,
      ];
  if (stopped !== null) {
    lines.push(stopped);
  }
  lines.push(...applyReport(ref.hostKind, result.applied, paths, result.restartRequired));
  return lines.join('\n');
}

/**
 * `/effort`: the thinking level of this Chat's effective model. Without an
 * argument it lists the levels that model accepts; with one it writes the Chat's
 * Chat entry's `thinking_level` override, and `default` removes that
 * override so the Chat follows `agent.thinking_level` again.
 */
export async function switchChatEffort(
  deps: BotCommandConfigDeps,
  argument: string | undefined,
  ref: ChatConfigRef,
): Promise<string> {
  const reloader = deps.configReloader;
  if (reloader === undefined) {
    return '运行时配置应用不可用。';
  }
  const config = deps.configStore.current().config;
  const chatConfig = resolveChatConfig(config, deps.store.orm, ref);
  if (chatConfig === undefined) {
    return '本 Chat 未在配置中找到。';
  }
  const target = writeTarget(ref, chatConfig);
  const requested = argument?.trim().toLowerCase();
  // Removing the override needs no model: it must still work when the Chat's
  // model is incomplete or unregistered, which is when the override is stuck.
  if (requested === 'default') {
    return await resetChatEffort(deps, target, ref);
  }
  const effective = resolveAgentSettings(config, chatConfig);
  const { provider, model: modelId, thinking_level: level } = effective;
  if (provider === undefined || modelId === undefined) {
    return '本群尚未配置模型，无法查看或设置思考强度。';
  }
  // The registered model, not the file entry: Pi derives the accepted levels
  // from the `thinkingLevelMap` the registry builds, which is what an invocation
  // actually runs with.
  const model = deps.configStore.current().models.getModel(provider, modelId);
  if (model === undefined) {
    return `模型 ${modelDisplayLabel(config, provider, modelId)} 未注册，无法查看或设置思考强度。`;
  }
  const supported = getSupportedThinkingLevels(model);

  if (requested === undefined) {
    return effortMenu(config, provider, modelId, level, chatConfig, supported);
  }

  if (!isThinkingLevel(requested)) {
    return `无效的思考强度: ${argument}。\n${effortMenu(config, provider, modelId, level, chatConfig, supported)}`;
  }
  if (!supported.includes(requested)) {
    return `${modelDisplayLabel(config, provider, modelId)} 不支持思考强度 ${requested}。可选: ${supported.join(', ')}`;
  }
  const result = await reloader.setChatThinkingLevel(target, requested);
  if (!result.ok) {
    return failedWrite(
      ref,
      result.fileWritten ? `已写入 config.jsonc，但应用失败: ${result.message}` : `设置失败: ${result.message}`,
      result.message,
    );
  }
  const lines = [`已为本群设置思考强度: ${requested}，已写入 config.jsonc，将在下一次 agent session 生效。`];
  lines.push(
    ...applyReport(
      ref.hostKind,
      result.applied,
      new Set([`${configuredChatPath(target.hostKind, target.configuredChatId)}.thinking_level`]),
      result.restartRequired,
    ),
  );
  return lines.join('\n');
}

/** `/effort default`: removes the Chat's thinking-level override. */
async function resetChatEffort(
  deps: BotCommandConfigDeps,
  target: ConfiguredChatTarget,
  ref: ChatConfigRef,
): Promise<string> {
  const reloader = deps.configReloader;
  if (reloader === undefined) {
    return '运行时配置应用不可用。';
  }
  const result = await reloader.resetChatThinkingLevel(target);
  if (!result.ok) {
    return failedWrite(
      ref,
      result.fileWritten ? `已写入 config.jsonc，但应用失败: ${result.message}` : `恢复失败: ${result.message}`,
      result.message,
    );
  }
  const current = deps.configStore.current().config;
  const inherited = resolveAgentSettings(current, resolveChatConfig(current, deps.store.orm, ref));
  const lines = [
    `已清除本群思考强度覆盖，跟随全局 ${inherited.thinking_level ?? '未配置'}，将在下一次 agent session 生效。`,
  ];
  lines.push(
    ...applyReport(
      ref.hostKind,
      result.applied,
      new Set([`${configuredChatPath(target.hostKind, target.configuredChatId)}.thinking_level`]),
      result.restartRequired,
    ),
  );
  return lines.join('\n');
}

/** The current level, what the model accepts, and how to change either. */
function effortMenu(
  config: RawConfig,
  provider: string,
  modelId: string,
  level: ModelThinkingLevel | undefined,
  chatConfig: ChatConfigEntry,
  supported: readonly ModelThinkingLevel[],
): string {
  // A reasoning model may declare a single level such as `high`; only an
  // `off`-only list means the model cannot think.
  const thinks = supported.some((entry) => entry !== 'off');
  return [
    `本群模型: ${modelDisplayLabel(config, provider, modelId)}`,
    `思考强度: ${level ?? '未配置'}${chatConfig.thinking_level === undefined ? '（继承全局）' : ''}`,
    `可选: ${supported.join(', ')}${thinks ? '' : '（该模型不支持思考）'}`,
    thinks ? '使用 /effort 级别 设置本群强度，/effort default 恢复继承全局' : '使用 /effort default 恢复继承全局',
  ].join('\n');
}

/** Changes the same apply carried in from the configuration file, and pending restarts. */
function applyReport(
  host: ChatConfigRef['hostKind'],
  applied: readonly string[],
  written: ReadonlySet<string>,
  restartRequired: readonly string[],
): string[] {
  const lines: string[] = [];
  const other = applied.filter((path) => !written.has(path));
  if (other.length > 0) {
    lines.push(otherChangesLine(host, other));
  }
  if (restartRequired.length > 0) {
    lines.push(`另有 ${restartRequired.length} 项配置需要重启后生效。`);
  }
  return lines;
}

function modelMenu(
  config: RawConfig,
  page: number,
  options: readonly AgentModelOption[],
  effective: AgentSettings,
  chatConfig: ChatConfigEntry,
): string {
  const hasProviderOverride = chatConfig.provider !== undefined;
  const hasModelOverride = chatConfig.model !== undefined;
  const hasThinkingOverride = chatConfig.thinking_level !== undefined;
  const pageCount = Math.max(1, Math.ceil(options.length / MODEL_PAGE_SIZE));
  const start = (page - 1) * MODEL_PAGE_SIZE;
  const end = Math.min(start + MODEL_PAGE_SIZE, options.length);
  const modelLabel =
    effective.provider === undefined || effective.model === undefined
      ? '未配置'
      : `${modelDisplayLabel(config, effective.provider, effective.model)}${hasProviderOverride || hasModelOverride ? '' : '（继承全局）'}`;
  const lines = [
    `本群模型: ${modelLabel}`,
    `思考强度: ${effective.thinking_level ?? '未配置'}${hasThinkingOverride ? '' : '（继承全局）'}`,
    `可用模型（第 ${page}/${pageCount} 页，共 ${options.length} 条）:`,
  ];
  for (let index = start; index < end; index += 1) {
    const option = options[index];
    if (option === undefined) {
      break;
    }
    lines.push(
      option.nickname === undefined
        ? `${index + 1}. ${option.provider} / ${option.model}（${option.name}）`
        : `${index + 1}. ${option.nickname}`,
    );
  }
  lines.push('使用 /model 序号 切换，/model page 页码 翻页，/model default 清除本群覆盖');
  return lines.join('\n');
}
