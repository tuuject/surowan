import { CAPABILITIES_PROMPT, CORE_AGENT_PROTOCOL } from './agent-protocol.ts';
import {
  type ChatLanguage,
  DEFAULT_CHAT_LANGUAGE,
  type DocumentationLocale,
  documentationLocale,
} from './chat-language.ts';
import type { HostKind } from './im-host/identity.ts';
import { productKnowledgeFor } from './product-knowledge.ts';
import { SYSTEM_URI_PREFIX, type SystemResources, type SystemSkill } from './system-resources.ts';
import { DISCORD_PROMPT_VARIANT } from './prompts/discord-variant.ts';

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
   * Edits of one System Skill's `SKILL.md`, by skill name, applied when the host
   * reads the document. A skill is shared documentation like the layers above, so
   * the host that words a sentence of it differently lists the sentence here
   * instead of forking the file.
   */
  readonly skills: Readonly<Record<string, readonly PromptEdit[]>>;
  /**
   * Text appended to the product knowledge partition for each documentation
   * locale. The partition is baked from the user manuals, so a note beside it
   * survives a re-bake where an edit inside it would not.
   */
  readonly productKnowledgeNotes: Readonly<Record<DocumentationLocale, string | null>>;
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

const cache = new Map<string, HostPromptLayers>();

/**
 * The shared layers as `host` and `language` read them; a host without a
 * variant gets the shared text itself, and product knowledge follows the Chat's
 * language (zh-* reads the Chinese partition, everything else English).
 */
export function hostPromptLayers(host: HostKind, language: ChatLanguage = DEFAULT_CHAT_LANGUAGE): HostPromptLayers {
  const key = `${host}:${language}`;
  const cached = cache.get(key);
  if (cached !== undefined) {
    return cached;
  }
  const variant = VARIANTS[host];
  const productKnowledge = productKnowledgeFor(language);
  const note = variant?.productKnowledgeNotes[documentationLocale(language)] ?? null;
  const layers: HostPromptLayers =
    variant === null
      ? { core: CORE_AGENT_PROTOCOL, capabilities: CAPABILITIES_PROMPT, productKnowledge }
      : {
          core: applyPromptEdits('core protocol', CORE_AGENT_PROTOCOL, variant.core),
          capabilities: applyPromptEdits('capabilities', CAPABILITIES_PROMPT, variant.capabilities),
          productKnowledge: note === null ? productKnowledge : `${productKnowledge}\n\n${note}`,
        };
  cache.set(key, layers);
  return layers;
}

/**
 * The skill index as `host` reads it. The index shows each skill's one-line
 * description, which is the first line of its document's front matter, so a
 * skill whose edits reach that line is listed with the edited line and the
 * document and the index never disagree. Every skill the host words the same
 * is the very same object, and a host without skill edits gets `skills` itself.
 */
export function hostSkillIndex(skills: readonly SystemSkill[], host: HostKind): readonly SystemSkill[] {
  const edits = VARIANTS[host]?.skills;
  if (edits === undefined || Object.keys(edits).length === 0) {
    return skills;
  }
  return skills.map((skill) => {
    const inDescription = (Object.hasOwn(edits, skill.name) ? edits[skill.name] : undefined)?.filter((edit) =>
      skill.description.includes(edit.find),
    );
    return inDescription === undefined || inDescription.length === 0
      ? skill
      : {
          ...skill,
          description: applyPromptEdits(`${skill.name} skill description`, skill.description, inDescription),
        };
  });
}

/**
 * `resources` as `host` reads it: the `SKILL.md` of a skill the host words
 * differently comes back with the host's edits, everything else is untouched.
 * A host without skill edits gets `resources` itself.
 */
export function hostSystemResources(resources: SystemResources, host: HostKind): SystemResources {
  const edits = VARIANTS[host]?.skills;
  if (edits === undefined || Object.keys(edits).length === 0) {
    return resources;
  }
  return {
    skills: resources.skills,
    resolve: (reference, base) => resources.resolve(reference, base),
    async readText(reference, base) {
      const resource = await resources.readText(reference, base);
      const path = resource.uri.startsWith(SYSTEM_URI_PREFIX) ? resource.uri.slice(SYSTEM_URI_PREFIX.length) : '';
      const [root, skill, file] = path.split('/');
      const skillEdits = root === 'skills' && file === 'SKILL.md' && skill !== undefined ? edits[skill] : undefined;
      return skillEdits === undefined
        ? resource
        : { ...resource, text: applyPromptEdits(`${skill} skill`, resource.text, skillEdits) };
    },
  };
}
