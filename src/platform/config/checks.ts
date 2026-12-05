import type {
  AgentSettings,
  DiscordFileChat,
  DiscordParticipationConfig,
  FileChat,
  FileConfig,
  ParticipationConfig,
} from './index.ts';
import { resolveAgentSettings } from './resolve.ts';
import { supportedThinkingLevels } from '../thinking-levels.ts';

/**
 * The field-level checks the semantic validators share: uniqueness, timezones,
 * participation windows, model references and thinking levels. They sit in a
 * leaf module so the section-specific validators (`semantics.ts` for Telegram
 * and the global sections, `discord-semantics.ts` for Discord) can both use
 * them without importing each other.
 */

export function validateModelReference(
  config: FileConfig,
  providerAlias: string,
  modelId: string,
  role: string,
  requiredInputs: readonly ('text' | 'image')[],
): void {
  const provider = config.providers[providerAlias];
  if (provider === undefined) {
    throw new Error(`${role}.provider references unknown alias ${providerAlias}`);
  }
  const model = provider.models.find((candidate) => candidate.id === modelId);
  if (model === undefined) {
    throw new Error(`${role}.model ${modelId} is absent from provider ${providerAlias}`);
  }
  for (const requiredInput of requiredInputs) {
    if (!model.input.includes(requiredInput)) {
      throw new Error(`${role}.model ${modelId} lacks ${requiredInput} input capability`);
    }
  }
}

/**
 * The configured level has to be one the agent model accepts: Pi would otherwise
 * clamp it on some adapters and send it unchanged on others.
 */
export function validateAgentThinkingLevel(config: FileConfig, settings: AgentSettings, label: string): void {
  const { provider, model: modelId, thinking_level: level } = settings;
  // An incomplete identity never runs, so there is nothing to check the level
  // against; the file stays loadable instead of rejecting a legal section.
  if (provider === undefined || modelId === undefined || level === undefined) {
    return;
  }
  const model = config.providers[provider]?.models.find((candidate) => candidate.id === modelId);
  if (model === undefined) {
    return;
  }
  const supported = supportedThinkingLevels(model);
  if (!supported.includes(level)) {
    throw new Error(
      `${label}.thinking_level ${level} is not supported by ${provider}/${modelId} (supported: ${supported.join(', ')})`,
    );
  }
}

// A zero-length window can never match, so it is a configuration mistake
// rather than a quiet way to disable one entry.
export function validateParticipation(
  participation: ParticipationConfig | DiscordParticipationConfig | undefined,
  label: string,
): void {
  for (const window of participation?.active_windows ?? []) {
    if (window.start === window.end) {
      throw new Error(`${label} has an empty active window: ${window.start}-${window.end}`);
    }
  }
}

/** The provider, model and thinking-level overrides one Chat entry may carry, on either host. */
export function validateChatAgentOverrides(
  config: FileConfig,
  chat: Pick<FileChat | DiscordFileChat, 'id' | 'provider' | 'model' | 'thinking_level'>,
): void {
  if (chat.provider !== undefined || chat.model !== undefined) {
    if (chat.provider === undefined || chat.model === undefined) {
      throw new Error(`Chat ${chat.id}: provider and model must both be set when overriding agent settings`);
    }
    validateModelReference(config, chat.provider, chat.model, `chat ${chat.id}`, ['text']);
  }
  if (chat.provider !== undefined || chat.thinking_level !== undefined) {
    validateAgentThinkingLevel(config, resolveAgentSettings(config, chat), `chat ${chat.id}`);
  }
}

export function validateTimezone(value: string, label: string): void {
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: value }).format();
  } catch {
    throw new Error(`Invalid ${label}: ${value}`);
  }
}

export function assertUnique<T>(items: readonly T[], select: (item: T) => string, label: string): void {
  const values = new Set<string>();
  for (const item of items) {
    const value = select(item);
    if (values.has(value)) {
      throw new Error(`Duplicate ${label}: ${value}`);
    }
    values.add(value);
  }
}
