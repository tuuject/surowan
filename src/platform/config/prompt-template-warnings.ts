import type { HostKind } from '../im-host/identity.ts';
import { stripHtmlComments } from '../prompt/markdown.ts';
import { boundPromptTemplateName, unknownPromptTemplateNames } from '../prompt/template.ts';
import type { RawConfig } from './index.ts';
import { allConfiguredChats } from './projection.ts';

export interface PromptTemplateRedactor {
  redact(text: string): string;
}

interface RawPromptTemplateUnknownVariableEntry {
  readonly layer: 'global' | 'group';
  readonly host?: HostKind;
  readonly chat_id: string | null;
  readonly names: readonly string[];
}

/** One prompt layer or Chat whose template references unknown names. */
export interface PromptTemplateUnknownVariableEntry {
  readonly layer: 'global' | 'group';
  /** Present for a configured Chat layer; absent for the global prompt. */
  readonly host?: HostKind;
  /** Configured Chat id for a group layer; `null` for the global prompt. */
  readonly chat_id: string | null;
  readonly names: readonly string[];
}

// Parsing is the expensive part and depends only on the immutable config
// snapshot; redaction and bounding happen per call because SecretStore learns
// new values over time.
const nameCache = new WeakMap<RawConfig, readonly RawPromptTemplateUnknownVariableEntry[]>();

/**
 * The unknown template names of the active configuration, grouped by layer and
 * Chat. Shared by the config loader (as check-config / startup warnings) and the
 * standing warning catalog so both read HTML comments the way the renderer does.
 * With a redactor, names are redacted before they are bounded, on every call.
 */
export function configuredPromptTemplateUnknownVariables(
  config: RawConfig,
  redactor?: PromptTemplateRedactor,
): readonly PromptTemplateUnknownVariableEntry[] {
  let rawEntries = nameCache.get(config);
  if (rawEntries === undefined) {
    const collected: RawPromptTemplateUnknownVariableEntry[] = [];
    const collect = (
      layer: 'global' | 'group',
      host: HostKind | undefined,
      chatId: string | null,
      text: string,
    ): void => {
      const names = unknownPromptTemplateNames(stripHtmlComments(text));
      if (names.length === 0) {
        return;
      }
      collected.push(host === undefined ? { layer, chat_id: chatId, names } : { layer, host, chat_id: chatId, names });
    };
    collect('global', undefined, null, config.agent.system_prompt);
    for (const { host, chat } of allConfiguredChats(config)) {
      collect('group', host, String(chat.id), chat.instructions);
    }
    rawEntries = collected;
    nameCache.set(config, rawEntries);
  }
  return rawEntries.map((entry) => ({
    ...entry,
    names: [
      ...new Set(
        entry.names.map((name) => boundPromptTemplateName(redactor === undefined ? name : redactor.redact(name))),
      ),
    ],
  }));
}

/** The human-readable line the config loader appends to `loaded.warnings`. */
export function promptTemplateUnknownVariableNotice(entry: PromptTemplateUnknownVariableEntry): string {
  const source =
    entry.layer === 'global'
      ? 'agent.system_prompt_file'
      : `${entry.host ?? 'chat'} chat ${entry.chat_id ?? '?'} instructions_file`;
  return `${source} contains unknown template variables: ${entry.names.join(', ')}`;
}
