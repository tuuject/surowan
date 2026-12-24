import { getSupportedThinkingLevels, type ModelThinkingLevel } from '@earendil-works/pi-ai';
import { type ChatLanguage, DEFAULT_CHAT_LANGUAGE, resolveChatLanguage } from '../../platform/chat-language.ts';
import type { ChatConfigEntry, ChatConfigRef, RawConfig } from '../../platform/config/index.ts';
import { configuredChatPath, resolveChatConfig } from '../../platform/config/index.ts';
import { completeAgentSettings, resolveAgentSettings } from '../../platform/config/resolve.ts';
import type { BotCommandConfigWriter, ConfiguredChatTarget } from '../../platform/config/write.ts';
import { hostExecutionProfile } from '../../platform/host-profile.ts';
import type { AgentModelSwitcher } from '../../platform/models/switch.ts';
import type { RuntimeConfigurationStore } from '../../platform/runtime-config.ts';
import { isThinkingLevel } from '../../platform/thinking-levels.ts';
import { findUserByUsername } from '../../store/senders.ts';
import type { BusinessStore } from '../../store/store.ts';
import { abortInvocationsLeavingModel } from '../model-switch.ts';
import type { BucketScheduler } from '../scheduler/index.ts';
import { botCommandEntry, hostOffers } from './catalog.ts';
import type { CommandSender, CommandTarget } from './index.ts';
import { commandMessages } from './messages/index.ts';
import { boundedModelLabel, commandReplyLimit, fitReplyText } from './format.ts';
import {
  applyReport,
  fitReplyWithDetails,
  MODEL_PAGE_SIZE,
  modelMenu,
  otherChangesLine,
  switchPaths,
} from './config-reply.ts';

export interface BotCommandConfigDeps {
  readonly store: BusinessStore;
  readonly configStore: RuntimeConfigurationStore;
  readonly modelSwitcher: AgentModelSwitcher | undefined;
  readonly configReloader: BotCommandConfigWriter | undefined;
  /** `/model` stops the runs of the Chat still on the model it replaces. */
  readonly scheduler: Pick<BucketScheduler, 'abortInvocations' | 'wake' | 'invocationSnapshot' | 'invocationStopping'>;
}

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

// The one command that may run in a chat the allowlist does not yet name:
// ingestion passes it through for admins precisely so it can extend the
// allowlist itself. The entry is appended to `telegram.chats` as `{ id }` and
// hot-applied, so the chat joins the normal ingestion path without a restart.
export async function allowlistChat(deps: BotCommandConfigDeps, ref: ChatConfigRef): Promise<string> {
  const replyLimit = commandReplyLimit(ref.hostKind);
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
    const failure = result.fileWritten
      ? messages.configWrittenApplyFailed(result.message)
      : messages.allowlistFailed(result.message);
    return failedWrite(ref, fitReplyText(failure, replyLimit), result.message);
  }
  const lines = [messages.allowlistAdded];
  if (result.restartRequired.length > 0) {
    lines.push(messages.restartRequired(result.restartRequired.length));
  }
  return fitReplyText(lines.join('\n'), replyLimit);
}

export async function setSelfIgnored(
  deps: BotCommandConfigDeps,
  ref: ChatConfigRef,
  sender: CommandSender | null,
  ignored: boolean,
): Promise<string> {
  const messages = commandMessages(chatLanguage(deps, ref));
  if (sender === null) {
    return messages.ignoreUnknownSender;
  }
  return await writeUserIgnored(deps, ref, sender.id, ignored, [
    ignored ? messages.ignoredDone : messages.unignoredDone,
  ]);
}

/**
 * `/ignorethem` and `/unignorethem`: an administrator edits another member's
 * entry in the list `/ignoreme` and `/unignoreme` edit, so either side can undo
 * the other. The reply reminds members of their own pair.
 */
export async function setMemberIgnored(
  deps: BotCommandConfigDeps,
  ref: ChatConfigRef,
  command: 'ignorethem' | 'unignorethem',
  target: CommandTarget | undefined,
): Promise<string> {
  const messages = commandMessages(chatLanguage(deps, ref));
  if (target === undefined) {
    return messages.memberTargetRequired(command);
  }
  if (target.kind === 'self') {
    return messages.memberTargetIsBot;
  }
  let id: bigint;
  let label: string | null;
  if (target.kind === 'user') {
    ({ id, label } = target);
  } else {
    const known = findUserByUsername(deps.store.orm, ref.hostKind, target.username);
    if (known === undefined) {
      return messages.memberTargetUnknown(`@${target.username}`, command);
    }
    id = known.id;
    label = known.displayName.replace(/\s+/g, ' ').trim();
  }
  // The id is always shown: a name alone does not tell the administrator who was meant.
  const member = label === null || label === '' ? id.toString() : `${label} (${id})`;
  const ignored = command === 'ignorethem';
  return await writeUserIgnored(deps, ref, id, ignored, [
    ignored ? messages.memberIgnoredDone(member) : messages.memberUnignoredDone(member),
    messages.selfIgnoreHint,
  ]);
}

function chatLanguage(deps: BotCommandConfigDeps, ref: ChatConfigRef): ChatLanguage {
  return resolveChatLanguage(resolveChatConfig(deps.configStore.current().config, deps.store.orm, ref)?.language);
}

/** Writes one member's entry in the Chat's `ignored_user_ids`; `done` opens the reply when it was applied. */
async function writeUserIgnored(
  deps: BotCommandConfigDeps,
  ref: ChatConfigRef,
  userId: bigint,
  ignored: boolean,
  done: readonly string[],
): Promise<string> {
  const chat = resolveChatConfig(deps.configStore.current().config, deps.store.orm, ref);
  const language = resolveChatLanguage(chat?.language);
  const messages = commandMessages(language);
  const replyLimit = commandReplyLimit(ref.hostKind);
  const reloader = deps.configReloader;
  if (reloader === undefined) {
    return messages.configApplyUnavailable;
  }
  if (chat === undefined) {
    return messages.chatNotFound;
  }
  const target = writeTarget(ref, chat);
  const result = await reloader.setChatUserIgnored(target, userId, ignored);
  if (!result.ok) {
    const failure = result.fileWritten
      ? messages.configWrittenApplyFailed(result.message)
      : messages.updateIgnoredFailed(result.message);
    return failedWrite(ref, fitReplyText(failure, replyLimit), result.message);
  }
  const lines = [...done];
  const written = `${configuredChatPath(target.hostKind, target.configuredChatId)}.ignored_user_ids`;
  const other = result.applied.filter((path) => path !== written);
  if (other.length > 0) {
    lines.push(otherChangesLine(ref.hostKind, other, language));
  }
  if (result.restartRequired.length > 0) {
    lines.push(messages.restartRequired(result.restartRequired.length));
  }
  return fitReplyText(lines.join('\n'), replyLimit);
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
      const menu = modelMenu(
        config,
        1,
        options,
        effective,
        chatConfig,
        language,
        replyLimit - messages.invalidPage.length,
      );
      return fitReplyText(`${messages.invalidPage}${menu}`, replyLimit);
    }
    return modelMenu(config, page, options, effective, chatConfig, language, replyLimit);
  }
  const reset = argument === 'default';
  const index = /^\d+$/.test(argument) ? Number.parseInt(argument, 10) : NaN;
  const option = options[index - 1];
  if (!reset && option === undefined) {
    const menu = modelMenu(
      config,
      1,
      options,
      effective,
      chatConfig,
      language,
      replyLimit - messages.invalidIndex.length,
    );
    return fitReplyText(`${messages.invalidIndex}${menu}`, replyLimit);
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
    const detailed = fitReplyWithDetails(replyLimit, [failure], stopped === null ? [] : [stopped]);
    return failedWrite(ref, detailed, result.message);
  }
  const current = deps.configStore.current().config;
  const settings = resolveAgentSettings(current, resolveChatConfig(current, deps.store.orm, ref));
  const active = completeAgentSettings(settings);
  const target =
    active === undefined ? messages.notConfigured : boundedModelLabel(current, active.provider, active.model);
  const paths = switchPaths(chatTarget);
  const primary = reset
    ? [messages.modelResetDone(target)]
    : [messages.modelSwitched(target), messages.thinkingReset(settings.thinking_level ?? messages.notConfigured)];
  if (stopped !== null) {
    primary.push(stopped);
  }
  const details = applyReport(ref.hostKind, result.applied, paths, result.restartRequired, language);
  return fitReplyWithDetails(replyLimit, primary, details);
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
  const replyLimit = commandReplyLimit(ref.hostKind);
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
    return fitReplyText(messages.modelNotRegistered(boundedModelLabel(config, provider, modelId)), replyLimit);
  }
  const supported = getSupportedThinkingLevels(model);

  if (requested === undefined) {
    return fitReplyText(effortMenu(config, provider, modelId, level, chatConfig, supported, language), replyLimit);
  }

  if (!isThinkingLevel(requested)) {
    return fitReplyWithDetails(
      replyLimit,
      [messages.invalidEffort(argument ?? requested)],
      [effortMenu(config, provider, modelId, level, chatConfig, supported, language)],
    );
  }
  if (!supported.includes(requested)) {
    return fitReplyText(
      messages.effortUnsupported(boundedModelLabel(config, provider, modelId), requested, supported.join(', ')),
      replyLimit,
    );
  }
  const result = await reloader.setChatThinkingLevel(target, requested);
  if (!result.ok) {
    const failure = result.fileWritten
      ? messages.configWrittenApplyFailed(result.message)
      : messages.effortSetFailed(result.message);
    return failedWrite(ref, fitReplyText(failure, replyLimit), result.message);
  }
  const details = applyReport(
    ref.hostKind,
    result.applied,
    new Set([`${configuredChatPath(target.hostKind, target.configuredChatId)}.thinking_level`]),
    result.restartRequired,
    language,
  );
  return fitReplyWithDetails(replyLimit, [messages.effortSet(requested)], details);
}

/** `/effort default`: removes the Chat's thinking-level override. */
async function resetChatEffort(
  deps: BotCommandConfigDeps,
  target: ConfiguredChatTarget,
  ref: ChatConfigRef,
  language: ChatLanguage,
): Promise<string> {
  const messages = commandMessages(language);
  const replyLimit = commandReplyLimit(ref.hostKind);
  const reloader = deps.configReloader;
  if (reloader === undefined) {
    return messages.configApplyUnavailable;
  }
  const result = await reloader.resetChatThinkingLevel(target);
  if (!result.ok) {
    const failure = result.fileWritten
      ? messages.configWrittenApplyFailed(result.message)
      : messages.effortResetFailed(result.message);
    return failedWrite(ref, fitReplyText(failure, replyLimit), result.message);
  }
  const current = deps.configStore.current().config;
  const inherited = resolveAgentSettings(current, resolveChatConfig(current, deps.store.orm, ref));
  const details = applyReport(
    ref.hostKind,
    result.applied,
    new Set([`${configuredChatPath(target.hostKind, target.configuredChatId)}.thinking_level`]),
    result.restartRequired,
    language,
  );
  return fitReplyWithDetails(
    replyLimit,
    [messages.effortResetDone(inherited.thinking_level ?? messages.notConfigured)],
    details,
  );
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
    messages.menuModelLine(boundedModelLabel(config, provider, modelId)),
    messages.menuEffortLine(level ?? messages.notConfigured, chatConfig.thinking_level === undefined),
    messages.menuAvailableLine(supported.join(', '), thinks),
    messages.effortMenuHowTo(thinks),
  ].join('\n');
}
