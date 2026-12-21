import { getSupportedThinkingLevels, type ModelThinkingLevel } from '@earendil-works/pi-ai';
import { type ChatLanguage, DEFAULT_CHAT_LANGUAGE, resolveChatLanguage } from '../../platform/chat-language.ts';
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
import { commandMessages } from './messages/index.ts';
import { commandReplyLimit } from './format.ts';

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
export const CONFIG_FAILED_REPLY = commandMessages(DEFAULT_CHAT_LANGUAGE).configFailed;

/**
 * A configuration command that failed on a host whose replies are seen by the
 * whole channel. The reason (a file path, another chat's id, a prompt location)
 * is the operator's to read; `BotCommandService` logs it and answers with
 * `CONFIG_FAILED_REPLY`.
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
  const chatConfig = resolveChatConfig(deps.configStore.current().config, deps.store.orm, ref);
  const language = resolveChatLanguage(chatConfig?.language);
  const messages = commandMessages(language);
  // The writer below adds a numeric Telegram entry. The service already refuses a
  // host the catalog does not list, but a Discord reference must never reach the
  // number conversion, whoever dispatches this.
  if (!hostOffers(botCommandEntry('allowlist'), ref.hostKind)) {
    return messages.unavailable;
  }
  if (chatConfig !== undefined) {
    return messages.alreadyAllowlisted;
  }
  const reloader = deps.configReloader;
  if (reloader === undefined) {
    return messages.configApplyUnavailable;
  }
  const chatId = ref.hostChatId === null ? Number.NaN : Number(ref.hostChatId);
  if (!Number.isSafeInteger(chatId) || chatId === 0) {
    return messages.invalidChatId(ref.hostChatId?.toString() ?? 'null');
  }
  const result = await reloader.addChat(chatId);
  if (!result.ok) {
    return result.fileWritten
      ? messages.configWrittenApplyFailed(result.message)
      : messages.allowlistFailed(result.message);
  }
  const lines = [messages.allowlistAdded];
  if (result.restartRequired.length > 0) {
    lines.push(messages.restartRequired(result.restartRequired.length));
  }
  return lines.join('\n');
}

export async function setSelfIgnored(
  deps: BotCommandConfigDeps,
  ref: ChatConfigRef,
  sender: CommandSender | null,
  ignored: boolean,
): Promise<string> {
  const config = deps.configStore.current().config;
  const chat = resolveChatConfig(config, deps.store.orm, ref);
  const language = resolveChatLanguage(chat?.language);
  const messages = commandMessages(language);
  if (sender === null) {
    return messages.ignoreUnknownSender;
  }
  const reloader = deps.configReloader;
  if (reloader === undefined) {
    return messages.configApplyUnavailable;
  }
  if (chat === undefined) {
    return messages.chatNotFound;
  }
  const target = writeTarget(ref, chat);
  const result = await reloader.setChatUserIgnored(target, sender.id, ignored);
  if (!result.ok) {
    return failedWrite(
      ref,
      result.fileWritten
        ? messages.configWrittenApplyFailed(result.message)
        : messages.updateIgnoredFailed(result.message),
      result.message,
    );
  }
  const lines = [ignored ? messages.ignoredDone : messages.unignoredDone];
  const written = `${configuredChatPath(target.hostKind, target.configuredChatId)}.ignored_user_ids`;
  const other = result.applied.filter((path) => path !== written);
  if (other.length > 0) {
    lines.push(otherChangesLine(ref.hostKind, other, language));
  }
  if (result.restartRequired.length > 0) {
    lines.push(messages.restartRequired(result.restartRequired.length));
  }
  return lines.join('\n');
}

/**
 * The line that says the same apply carried other changes in from the file.
 * The paths name other chats, sections and prompt files, so a host whose replies
 * the whole channel reads gets the number alone.
 */
function otherChangesLine(host: ChatConfigRef['hostKind'], other: readonly string[], language: ChatLanguage): string {
  const messages = commandMessages(language);
  return detailedReplies(host)
    ? messages.otherChangesDetailed(other.join(', '))
    : messages.otherChangesCounted(other.length);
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
  const before = deps.configStore.current();
  const config = before.config;
  const replyLimit = commandReplyLimit(ref.hostKind);
  const chatConfig = resolveChatConfig(config, deps.store.orm, ref);
  const language = resolveChatLanguage(chatConfig?.language);
  const messages = commandMessages(language);
  const switcher = deps.modelSwitcher;
  const reloader = deps.configReloader;
  if (switcher === undefined || reloader === undefined) {
    return messages.modelUnavailable;
  }
  if (chatConfig === undefined) {
    return messages.chatNotFound;
  }
  const chatTarget = writeTarget(ref, chatConfig);
  const effective = resolveAgentSettings(config, chatConfig);
  const options = switcher.list();

  if (argument === undefined) {
    return modelMenu(config, 1, options, effective, chatConfig, language, replyLimit);
  }

  const pageMatch = /^page\s+(\d+)$/.exec(argument);
  if (pageMatch !== null) {
    const page = Number.parseInt(pageMatch[1] ?? '', 10);
    const pageCount = Math.max(1, Math.ceil(options.length / MODEL_PAGE_SIZE));
    if (!Number.isSafeInteger(page) || page < 1 || page > pageCount) {
      return `${messages.invalidPage}${modelMenu(
        config,
        1,
        options,
        effective,
        chatConfig,
        language,
        replyLimit - messages.invalidPage.length,
      )}`;
    }
    return modelMenu(config, page, options, effective, chatConfig, language, replyLimit);
  }
  const reset = argument === 'default';
  const index = /^\d+$/.test(argument) ? Number.parseInt(argument, 10) : NaN;
  const option = options[index - 1];
  if (!reset && option === undefined) {
    return `${messages.invalidIndex}${modelMenu(
      config,
      1,
      options,
      effective,
      chatConfig,
      language,
      replyLimit - messages.invalidIndex.length,
    )}`;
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
  const stopped = aborted > 0 ? messages.stoppedOldModelRuns(aborted) : null;
  if (!result.ok) {
    const modelFailure = reset ? messages.resetModelFailed : messages.switchModelFailed;
    const failure = result.fileWritten
      ? messages.configWrittenApplyFailed(result.message)
      : modelFailure(result.message);
    return failedWrite(ref, stopped === null ? failure : `${failure}\n${stopped}`, result.message);
  }
  const current = deps.configStore.current().config;
  const settings = resolveAgentSettings(current, resolveChatConfig(current, deps.store.orm, ref));
  const active = completeAgentSettings(settings);
  const target =
    active === undefined ? messages.notConfigured : modelDisplayLabel(current, active.provider, active.model);
  const paths = switchPaths(chatTarget);
  const lines = reset
    ? [messages.modelResetDone(target)]
    : [messages.modelSwitched(target), messages.thinkingReset(settings.thinking_level ?? messages.notConfigured)];
  if (stopped !== null) {
    lines.push(stopped);
  }
  lines.push(...applyReport(ref.hostKind, result.applied, paths, result.restartRequired, language));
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
  const config = deps.configStore.current().config;
  const chatConfig = resolveChatConfig(config, deps.store.orm, ref);
  const language = resolveChatLanguage(chatConfig?.language);
  const messages = commandMessages(language);
  if (reloader === undefined) {
    return messages.configApplyUnavailable;
  }
  if (chatConfig === undefined) {
    return messages.chatNotFound;
  }
  const target = writeTarget(ref, chatConfig);
  const requested = argument?.trim().toLowerCase();
  // Removing the override needs no model: it must still work when the Chat's
  // model is incomplete or unregistered, which is when the override is stuck.
  if (requested === 'default') {
    return await resetChatEffort(deps, target, ref, language);
  }
  const effective = resolveAgentSettings(config, chatConfig);
  const { provider, model: modelId, thinking_level: level } = effective;
  if (provider === undefined || modelId === undefined) {
    return messages.noModelConfigured;
  }
  // The registered model, not the file entry: Pi derives the accepted levels
  // from the `thinkingLevelMap` the registry builds, which is what an invocation
  // actually runs with.
  const model = deps.configStore.current().models.getModel(provider, modelId);
  if (model === undefined) {
    return messages.modelNotRegistered(modelDisplayLabel(config, provider, modelId));
  }
  const supported = getSupportedThinkingLevels(model);

  if (requested === undefined) {
    return effortMenu(config, provider, modelId, level, chatConfig, supported, language);
  }

  if (!isThinkingLevel(requested)) {
    return `${messages.invalidEffort(argument ?? requested)}\n${effortMenu(config, provider, modelId, level, chatConfig, supported, language)}`;
  }
  if (!supported.includes(requested)) {
    return messages.effortUnsupported(modelDisplayLabel(config, provider, modelId), requested, supported.join(', '));
  }
  const result = await reloader.setChatThinkingLevel(target, requested);
  if (!result.ok) {
    return failedWrite(
      ref,
      result.fileWritten ? messages.configWrittenApplyFailed(result.message) : messages.effortSetFailed(result.message),
      result.message,
    );
  }
  const lines = [messages.effortSet(requested)];
  lines.push(
    ...applyReport(
      ref.hostKind,
      result.applied,
      new Set([`${configuredChatPath(target.hostKind, target.configuredChatId)}.thinking_level`]),
      result.restartRequired,
      language,
    ),
  );
  return lines.join('\n');
}

/** `/effort default`: removes the Chat's thinking-level override. */
async function resetChatEffort(
  deps: BotCommandConfigDeps,
  target: ConfiguredChatTarget,
  ref: ChatConfigRef,
  language: ChatLanguage,
): Promise<string> {
  const messages = commandMessages(language);
  const reloader = deps.configReloader;
  if (reloader === undefined) {
    return messages.configApplyUnavailable;
  }
  const result = await reloader.resetChatThinkingLevel(target);
  if (!result.ok) {
    return failedWrite(
      ref,
      result.fileWritten
        ? messages.configWrittenApplyFailed(result.message)
        : messages.effortResetFailed(result.message),
      result.message,
    );
  }
  const current = deps.configStore.current().config;
  const inherited = resolveAgentSettings(current, resolveChatConfig(current, deps.store.orm, ref));
  const lines = [messages.effortResetDone(inherited.thinking_level ?? messages.notConfigured)];
  lines.push(
    ...applyReport(
      ref.hostKind,
      result.applied,
      new Set([`${configuredChatPath(target.hostKind, target.configuredChatId)}.thinking_level`]),
      result.restartRequired,
      language,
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
  language: ChatLanguage,
): string {
  const messages = commandMessages(language);
  // A reasoning model may declare a single level such as `high`; only an
  // `off`-only list means the model cannot think.
  const thinks = supported.some((entry) => entry !== 'off');
  return [
    messages.menuModelLine(modelDisplayLabel(config, provider, modelId)),
    messages.menuEffortLine(level ?? messages.notConfigured, chatConfig.thinking_level === undefined),
    messages.menuAvailableLine(supported.join(', '), thinks),
    messages.effortMenuHowTo(thinks),
  ].join('\n');
}

/** Changes the same apply carried in from the configuration file, and pending restarts. */
function applyReport(
  host: ChatConfigRef['hostKind'],
  applied: readonly string[],
  written: ReadonlySet<string>,
  restartRequired: readonly string[],
  language: ChatLanguage,
): string[] {
  const lines: string[] = [];
  const other = applied.filter((path) => !written.has(path));
  if (other.length > 0) {
    lines.push(otherChangesLine(host, other, language));
  }
  if (restartRequired.length > 0) {
    lines.push(commandMessages(language).restartRequired(restartRequired.length));
  }
  return lines;
}

function modelMenu(
  config: RawConfig,
  page: number,
  options: readonly AgentModelOption[],
  effective: AgentSettings,
  chatConfig: ChatConfigEntry,
  language: ChatLanguage,
  maxCharacters: number,
): string {
  const messages = commandMessages(language);
  const hasProviderOverride = chatConfig.provider !== undefined;
  const hasModelOverride = chatConfig.model !== undefined;
  const hasThinkingOverride = chatConfig.thinking_level !== undefined;
  const pageCount = Math.max(1, Math.ceil(options.length / MODEL_PAGE_SIZE));
  const start = (page - 1) * MODEL_PAGE_SIZE;
  const end = Math.min(start + MODEL_PAGE_SIZE, options.length);
  const modelLabel =
    effective.provider === undefined || effective.model === undefined
      ? messages.notConfigured
      : `${modelDisplayLabel(config, effective.provider, effective.model)}${hasProviderOverride || hasModelOverride ? '' : messages.inheritedGlobalSuffix}`;
  const prefixLines = [
    messages.menuModelLine(modelLabel),
    messages.menuEffortLine(effective.thinking_level ?? messages.notConfigured, !hasThinkingOverride),
    messages.modelListHeading(page, pageCount, options.length),
  ];
  const entryLines: string[] = [];
  for (let index = start; index < end; index += 1) {
    const option = options[index];
    if (option === undefined) {
      break;
    }
    entryLines.push(
      option.nickname === undefined
        ? messages.modelListOption(index + 1, option.provider, option.model, option.name)
        : messages.modelListNickname(index + 1, option.nickname),
    );
  }
  const render = (kept: number): string => {
    const lines = [...prefixLines, ...entryLines.slice(0, kept)];
    const omitted = entryLines.length - kept;
    if (omitted > 0) {
      lines.push(messages.modelListOmitted(omitted));
    }
    lines.push(messages.modelMenuHowTo);
    return lines.join('\n');
  };
  const full = render(entryLines.length);
  if (full.length <= maxCharacters) {
    return full;
  }
  for (let kept = entryLines.length - 1; kept >= 0; kept -= 1) {
    const candidate = render(kept);
    if (candidate.length <= maxCharacters) {
      return candidate;
    }
  }
  return render(0);
}
