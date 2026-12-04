import { CAPABILITIES_PROMPT, CORE_AGENT_PROTOCOL } from './agent-protocol.ts';
import type { HostKind } from './im-host/identity.ts';
import { DISCORD_PROMPT_VARIANT } from './prompts/discord-variant.ts';
import { PRODUCT_KNOWLEDGE_INDEX } from './product-knowledge.ts';

/**
 * The shared prompt layers are written around Telegram, and a Playground room
 * runs on them as they are. A host whose wording differs says so here instead
 * of forking the text: the shared layer stays the single source of every rule,
 * and the host lists the exact sentences it words differently.
 */

/** One exact piece of a shared layer a host words differently. */
export interface PromptEdit {
  readonly find: string;
  /** What the host reads instead; an empty string removes the piece. */
  readonly replace: string;
}

/** How one host's prompt differs from the shared layers. */
export interface HostPromptVariant {
  readonly core: readonly PromptEdit[];
  readonly capabilities: readonly PromptEdit[];
  /**
   * Text appended to the product knowledge index. The index is baked from the
   * user manuals, so a note beside it survives a re-bake where an edit inside it
   * would not.
   */
  readonly productKnowledgeNote: string | null;
}

/** The three shared layers as one host reads them. */
export interface HostPromptLayers {
  readonly core: string;
  readonly capabilities: string;
  readonly productKnowledge: string;
}

/** `null` is a host that reads the shared layers exactly as written. */
const VARIANTS: Record<HostKind, HostPromptVariant | null> = {
  telegram: null,
  playground: null,
  discord: DISCORD_PROMPT_VARIANT,
};

/**
 * Applies a host's edits to one layer. An edit whose text is not in the layer
 * exactly once is an error: the shared text moved and the host's wording has to
 * move with it, which is better caught than silently left unapplied.
 */
export function applyPromptEdits(layer: string, text: string, edits: readonly PromptEdit[]): string {
  let result = text;
  for (const edit of edits) {
    const first = result.indexOf(edit.find);
    if (first === -1 || result.indexOf(edit.find, first + 1) !== -1) {
      throw new Error(`a host prompt edit does not match the ${layer} layer exactly once: ${edit.find.slice(0, 60)}`);
    }
    result = `${result.slice(0, first)}${edit.replace}${result.slice(first + edit.find.length)}`;
  }
  return result;
}

const cache = new Map<HostKind, HostPromptLayers>();

/** The shared layers as `host` reads them; a host without a variant gets the shared text itself. */
export function hostPromptLayers(host: HostKind): HostPromptLayers {
  const cached = cache.get(host);
  if (cached !== undefined) {
    return cached;
  }
  const variant = VARIANTS[host];
  const layers: HostPromptLayers =
    variant === null
      ? { core: CORE_AGENT_PROTOCOL, capabilities: CAPABILITIES_PROMPT, productKnowledge: PRODUCT_KNOWLEDGE_INDEX }
      : {
          core: applyPromptEdits('core protocol', CORE_AGENT_PROTOCOL, variant.core),
          capabilities: applyPromptEdits('capabilities', CAPABILITIES_PROMPT, variant.capabilities),
          productKnowledge:
            variant.productKnowledgeNote === null
              ? PRODUCT_KNOWLEDGE_INDEX
              : `${PRODUCT_KNOWLEDGE_INDEX}\n\n${variant.productKnowledgeNote}`,
        };
  cache.set(host, layers);
  return layers;
}
