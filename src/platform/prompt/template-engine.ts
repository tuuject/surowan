import type { TemplateSpans } from 'mustache';
import Mustache from 'mustache';
import type { PromptTemplateValues } from './template.ts';

// Prompts are small to parse, and replay overrides can be up to 65,536 chars:
// never keep them in mustache.js's process-wide template cache.
Mustache.templateCache = undefined;

/** Every leaf path a template may reference, in a stable order. */
export const PROMPT_TEMPLATE_KEYS: readonly string[] = [
  'agent.nickname',
  'agent.provider',
  'agent.model',
  'vision.provider',
  'vision.model',
  'timezone',
  'ctx.platform',
  'ctx.is_telegram',
  'ctx.is_discord',
  'ctx.is_playground',
  'ctx.is_private',
  'ctx.is_group',
  'ctx.group_name',
];

const CONTAINER_PATHS = new Set(['agent', 'vision', 'ctx']);
const BOOLEAN_PATHS = new Set([
  'ctx.is_telegram',
  'ctx.is_discord',
  'ctx.is_playground',
  'ctx.is_private',
  'ctx.is_group',
]);
/** Static leaf lookup for the analyzer: booleans stay booleans so section shape stays exact. */
const STATIC_VALUES: ReadonlyMap<string, LeafValue> = new Map(
  PROMPT_TEMPLATE_KEYS.map((path) => [path, BOOLEAN_PATHS.has(path) ? false : ''] as const),
);
const MAX_TEMPLATE_SECTION_DEPTH = 32;
const MAX_REPORTED_NAME_CODE_POINTS = 64;
const MAX_ERROR_REASON_CODE_POINTS = 160;

type LeafValue = string | boolean;
type Tokens = TemplateSpans;

/**
 * One name-resolution context. Object frames carry a dotted prefix; value
 * frames carry a pushed string leaf (used by `{{.}}`); opaque frames stand for
 * an unknown section whose children are still analyzed but render nothing.
 */
type Frame =
  | { readonly kind: 'object'; readonly prefix: string }
  | { readonly kind: 'value'; readonly value: string }
  | { readonly kind: 'opaque' };

type Resolution =
  | { readonly kind: 'leaf'; readonly value: LeafValue }
  | { readonly kind: 'container'; readonly path: string }
  | { readonly kind: 'unknown' };

interface WalkFrame {
  readonly tokens: Tokens;
  index: number;
  readonly stack: readonly Frame[];
}

function childrenOf(token: TemplateSpans[number]): Tokens | null {
  const children = (token as unknown as readonly unknown[])[4];
  return Array.isArray(children) ? (children as Tokens) : null;
}

function resolveName(
  name: string,
  stack: readonly Frame[],
  lookup: (path: string) => LeafValue | undefined,
): Resolution {
  if (name === '.') {
    const top = stack[stack.length - 1];
    return top?.kind === 'value' ? { kind: 'leaf', value: top.value } : { kind: 'unknown' };
  }
  for (let index = stack.length - 1; index >= 0; index -= 1) {
    const frame = stack[index];
    if (frame === undefined || frame.kind !== 'object') {
      continue;
    }
    const path = frame.prefix.length === 0 ? name : `${frame.prefix}.${name}`;
    const value = lookup(path);
    if (value !== undefined) {
      return { kind: 'leaf', value };
    }
    if (CONTAINER_PATHS.has(path)) {
      return { kind: 'container', path };
    }
  }
  return { kind: 'unknown' };
}

function validateTokens(tokens: Tokens, maxDepth: number): void {
  const frames: { readonly tokens: Tokens; index: number; readonly depth: number }[] = [{ tokens, index: 0, depth: 0 }];
  while (frames.length > 0) {
    const frame = frames[frames.length - 1];
    if (frame === undefined) {
      break;
    }
    if (frame.index >= frame.tokens.length) {
      frames.pop();
      continue;
    }
    const token = frame.tokens[frame.index];
    frame.index += 1;
    if (token === undefined) {
      continue;
    }
    const symbol = token[0];
    if (symbol === 'name' || symbol === '&' || symbol === '#' || symbol === '^' || symbol === '>') {
      if (token[1].trim().length === 0) {
        throw new Error(`empty template name at ${String(token[2])}`);
      }
    }
    if (symbol !== '#' && symbol !== '^') {
      continue;
    }
    const children = childrenOf(token);
    if (children === null) {
      continue;
    }
    const depth = frame.depth + 1;
    if (depth > maxDepth) {
      throw new Error(`section nesting exceeds ${maxDepth}`);
    }
    frames.push({ tokens: children, index: 0, depth });
  }
}

function parseTemplate(template: string): Tokens {
  return Mustache.parse(template);
}

/** Bound parser diagnostics while preserving mustache's trailing ` at <pos>` offset. */
function boundedReason(reason: string): string {
  const collapsed = reason.replace(/\s+/g, ' ').trim();
  const position = / at \d+$/.exec(collapsed)?.[0] ?? '';
  const head = position.length > 0 ? collapsed.slice(0, -position.length) : collapsed;
  const available = Math.max(1, MAX_ERROR_REASON_CODE_POINTS - [...position].length);
  const codePoints = [...head];
  if (codePoints.length <= available) {
    return `${head}${position}`;
  }
  return `${codePoints.slice(0, Math.max(0, available - 1)).join('')}…${position}`;
}

function parseValidated(template: string, label: string): Tokens {
  try {
    const tokens = parseTemplate(template);
    validateTokens(tokens, MAX_TEMPLATE_SECTION_DEPTH);
    return tokens;
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    throw new Error(`${label} contains a malformed template expression: ${boundedReason(reason)}`);
  }
}

function collapsedName(name: string): string {
  return name.replace(/\s+/g, ' ').trim();
}

/** The template module owns the single name-bounding rule for every caller. */
export function boundPromptTemplateName(name: string): string {
  const collapsed = collapsedName(name);
  const codePoints = [...collapsed];
  if (codePoints.length <= MAX_REPORTED_NAME_CODE_POINTS) {
    return collapsed;
  }
  return `${codePoints.slice(0, MAX_REPORTED_NAME_CODE_POINTS - 1).join('')}…`;
}

function leafMap(values: PromptTemplateValues): ReadonlyMap<string, LeafValue> {
  const map = new Map<string, LeafValue>();
  map.set('agent.nickname', values.agent.nickname ?? `${values.agent.provider} / ${values.agent.model}`);
  map.set('agent.provider', values.agent.provider);
  map.set('agent.model', values.agent.model);
  map.set('vision.provider', values.vision.provider);
  map.set('vision.model', values.vision.model);
  map.set('timezone', values.timezone);
  map.set('ctx.platform', values.ctx.platform);
  map.set('ctx.is_telegram', values.ctx.is_telegram);
  map.set('ctx.is_discord', values.ctx.is_discord);
  map.set('ctx.is_playground', values.ctx.is_playground);
  map.set('ctx.is_private', values.ctx.is_private);
  map.set('ctx.is_group', values.ctx.is_group);
  map.set('ctx.group_name', values.ctx.group_name);
  return map;
}

function renderTokens(tokens: Tokens, stack: readonly Frame[], values: ReadonlyMap<string, LeafValue>): string {
  let output = '';
  for (const token of tokens) {
    const symbol = token[0];
    if (symbol === 'text') {
      output += token[1];
      continue;
    }
    if (symbol === 'name' || symbol === '&') {
      const resolved = resolveName(token[1], stack, (path) => values.get(path));
      if (resolved.kind === 'leaf') {
        output += String(resolved.value);
      }
      continue;
    }
    if (symbol === '#') {
      const resolved = resolveName(token[1], stack, (path) => values.get(path));
      const children = childrenOf(token);
      if (children === null) {
        continue;
      }
      if (resolved.kind === 'container') {
        output += renderTokens(children, [...stack, { kind: 'object', prefix: resolved.path }], values);
      } else if (resolved.kind === 'leaf') {
        if (typeof resolved.value === 'boolean') {
          if (resolved.value) {
            output += renderTokens(children, stack, values);
          }
        } else if (resolved.value.length > 0) {
          output += renderTokens(children, [...stack, { kind: 'value', value: resolved.value }], values);
        }
      }
      continue;
    }
    if (symbol === '^') {
      const resolved = resolveName(token[1], stack, (path) => values.get(path));
      const children = childrenOf(token);
      if (children === null) {
        continue;
      }
      const render =
        resolved.kind === 'unknown' ||
        (resolved.kind === 'leaf' &&
          (typeof resolved.value === 'boolean' ? !resolved.value : resolved.value.length === 0));
      if (render) {
        output += renderTokens(children, stack, values);
      }
    }
    // '>' partials, '!' comments and '=' delimiters produce nothing.
  }
  return output;
}

/**
 * The unbounded template names that would silently render empty (whitespace
 * collapsed, not truncated). Shared with the config collector so redaction can
 * run before bounding; public callers normally use
 * {@link unknownPromptTemplateVariables} instead.
 */
export function unknownPromptTemplateNames(template: string): string[] {
  const unknown = new Set<string>();
  const add = (name: string): void => {
    unknown.add(collapsedName(name));
  };
  const lookup = (path: string): LeafValue | undefined => STATIC_VALUES.get(path);
  const root: readonly Frame[] = [{ kind: 'object', prefix: '' }];
  const frames: WalkFrame[] = [{ tokens: parseValidated(template, 'Template'), index: 0, stack: root }];
  while (frames.length > 0) {
    const frame = frames[frames.length - 1];
    if (frame === undefined) {
      break;
    }
    if (frame.index >= frame.tokens.length) {
      frames.pop();
      continue;
    }
    const token = frame.tokens[frame.index];
    frame.index += 1;
    if (token === undefined) {
      continue;
    }
    const symbol = token[0];
    if (symbol === 'text' || symbol === '!' || symbol === '=') {
      continue;
    }
    if (symbol === '>') {
      // Partials are not configured: they would render nothing, so name them.
      add(`> ${token[1]}`);
      continue;
    }
    if (symbol === 'name' || symbol === '&') {
      if (token[1] === '.') {
        if (resolveName('.', frame.stack, lookup).kind !== 'leaf') {
          add('.');
        }
      } else if (resolveName(token[1], frame.stack, lookup).kind !== 'leaf') {
        add(token[1]);
      }
      continue;
    }
    if (symbol === '#') {
      const resolved = resolveName(token[1], frame.stack, lookup);
      let childStack: readonly Frame[] = frame.stack;
      if (resolved.kind === 'container') {
        childStack = [...frame.stack, { kind: 'object', prefix: resolved.path }];
      } else if (resolved.kind === 'leaf') {
        // Boolean-leaf sections keep the same context; string-leaf sections push
        // a value frame, so `.` is known there.
        childStack =
          typeof resolved.value === 'boolean'
            ? frame.stack
            : [...frame.stack, { kind: 'value', value: resolved.value }];
      } else {
        add(token[1]);
        childStack = [...frame.stack, { kind: 'opaque' }];
      }
      const children = childrenOf(token);
      if (children !== null) {
        frames.push({ tokens: children, index: 0, stack: childStack });
      }
      continue;
    }
    if (symbol === '^') {
      if (token[1] === '.') {
        if (resolveName('.', frame.stack, lookup).kind !== 'leaf') {
          add('.');
        }
      } else if (resolveName(token[1], frame.stack, lookup).kind === 'unknown') {
        add(token[1]);
      }
      // Inverted sections never push a context: children keep the same stack.
      const children = childrenOf(token);
      if (children !== null) {
        frames.push({ tokens: children, index: 0, stack: frame.stack });
      }
    }
  }
  return [...unknown];
}

/**
 * The template names that would silently render empty: unknown variables,
 * relative names that resolve nowhere, `{{.}}` outside a positive string
 * section, and partials (the engine has none). Parse errors throw, so callers
 * validating operator input still reject a malformed template before it reaches
 * config or the panel.
 */
export function unknownPromptTemplateVariables(template: string): string[] {
  return [...new Set(unknownPromptTemplateNames(template).map(boundPromptTemplateName))];
}

/** Rejects malformed mustache syntax and section nesting deeper than 32. */
export function validatePromptTemplate(template: string, label: string): void {
  parseValidated(template, label);
}

/**
 * Renders one operator template from parsed tokens with the same resolution the
 * analyzer uses. There are no partials, no prototype or string-property
 * lookups, and HTML escaping is off: prompts are operator-authored text for the
 * model, not HTML. Unknown names and containers render empty.
 */
export function renderPromptTemplate(template: string, values: PromptTemplateValues): string {
  const tokens = parseValidated(template, 'Prompt');
  return renderTokens(tokens, [{ kind: 'object', prefix: '' }], leafMap(values));
}
