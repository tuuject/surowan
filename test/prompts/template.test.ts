import Mustache from 'mustache';
import { expect, test } from 'vitest';
import { composeAgentPrompt, preparePromptOverride, PromptOverrideError } from '../../src/platform/agent-prompt.ts';
import {
  type PromptTemplateValues,
  renderPromptTemplate,
  unknownPromptTemplateVariables,
  validatePromptTemplate,
} from '../../src/platform/prompt/template.ts';

const LAYERS = {
  prefix: 'fixed prefix',
  global: 'global {{agent.model}}',
  group: 'group {{timezone}}',
};
const VALUES: PromptTemplateValues = {
  agent: { provider: 'gateway', model: 'chat-model' },
  vision: { provider: 'vision-gateway', model: 'vision-model' },
  timezone: 'Asia/Shanghai',
  ctx: {
    platform: 'telegram',
    is_telegram: true,
    is_discord: false,
    is_playground: false,
    is_private: false,
    is_group: true,
    group_name: 'Surowan Group',
  },
};

/** The pre-mustache engine, kept here only as the byte-identity oracle. */
function legacyRender(template: string, values: PromptTemplateValues): string {
  const table: Record<string, () => string> = {
    'agent.provider': () => values.agent.provider,
    'agent.model': () => values.agent.model,
    'agent.nickname': () => values.agent.nickname ?? `${values.agent.provider} / ${values.agent.model}`,
    'vision.provider': () => values.vision.provider,
    'vision.model': () => values.vision.model,
    timezone: () => values.timezone,
  };
  return template.replace(/\{\{([\s\S]*?)\}\}/g, (_match, rawKey: string) => {
    const key = rawKey.trim();
    const resolve = table[key];
    if (resolve === undefined) {
      throw new Error(`unexpected legacy key ${key}`);
    }
    return resolve();
  });
}

test('malformed mustache syntax throws; unknown names render empty and are reported', () => {
  expect(() => validatePromptTemplate('{{agent.model', 'system prompt')).toThrow('malformed template expression');
  expect(() => validatePromptTemplate('{{#ctx.is_group}}x', 'system prompt')).toThrow('malformed template expression');
  expect(() => validatePromptTemplate('{{/ctx.is_group}}', 'system prompt')).toThrow('malformed template expression');
  expect(() => validatePromptTemplate('{{agent.api_key}}', 'system prompt')).not.toThrow();
  expect(renderPromptTemplate('A{{agent.api_key}}B{{ nope }}C', VALUES)).toBe('ABC');
  expect(unknownPromptTemplateVariables('{{agent.api_key}} {{ nope }} {{> partial }}')).toEqual([
    'agent.api_key',
    'nope',
    '> partial',
  ]);
  // A partial silently renders empty rather than throwing.
  expect(renderPromptTemplate('a{{> partial }}b', VALUES)).toBe('ab');
});

test('inherited names, functions, partials and containers render empty without leaking prototypes', () => {
  expect(Mustache.templateCache).toBeUndefined();
  expect(renderPromptTemplate('{{toString}}|{{valueOf}}|{{constructor}}|{{hasOwnProperty}}', VALUES)).toBe('|||');
  expect(renderPromptTemplate('a{{> toString}}b{{> missing}}c', VALUES)).toBe('abc');
  expect(renderPromptTemplate('A{{ ctx }}B{{ agent }}C{{ vision }}D', VALUES)).toBe('ABCD');
  expect(unknownPromptTemplateVariables('{{toString}} {{> toString}} {{ctx}}')).toEqual([
    'toString',
    '> toString',
    'ctx',
  ]);
});

test('the current-value name . is known only directly inside a positive leaf section', () => {
  expect(unknownPromptTemplateVariables('{{.}}')).toEqual(['.']);
  expect(unknownPromptTemplateVariables('{{#ctx}}{{.}}{{/ctx}}')).toEqual(['.']);
  expect(unknownPromptTemplateVariables('{{#agent.model}}{{.}}{{/agent.model}}')).toEqual([]);
  expect(unknownPromptTemplateVariables('{{#agent.model}}{{#ctx}}{{.}}{{/ctx}}{{/agent.model}}')).toEqual(['.']);
  expect(renderPromptTemplate('{{#agent.model}}[{{.}}]{{/agent.model}}', VALUES)).toBe('[chat-model]');
});

test('inverted sections never push a context for relative names', () => {
  expect(unknownPromptTemplateVariables('{{^ctx}}{{platform}}{{/ctx}}')).toEqual(['platform']);
  expect(unknownPromptTemplateVariables('{{^ctx.is_group}}{{platform}}{{/ctx.is_group}}')).toEqual(['platform']);
  expect(unknownPromptTemplateVariables('{{^ctx.is_group}}{{timezone}}{{/ctx.is_group}}')).toEqual([]);
});

test('section nesting deeper than 32 is rejected as malformed before rendering', () => {
  const nested = (depth: number): string => `${'{{#ctx}}'.repeat(depth)}x${'{{/ctx}}'.repeat(depth)}`;
  expect(() => validatePromptTemplate(nested(32), 'prompt')).not.toThrow();
  expect(() => validatePromptTemplate(nested(33), 'prompt')).toThrow('malformed template expression');
  expect(() => renderPromptTemplate(nested(33), VALUES)).toThrow('malformed template expression');
});

test('probes: triple braces, amp containers, inherited names, string properties and boolean-section .', () => {
  for (const [template, expectedName] of [
    ['{{{ctx}}}', 'ctx'],
    ['{{& agent}}', 'agent'],
  ] as const) {
    expect(renderPromptTemplate(template, VALUES)).toBe('');
    expect(unknownPromptTemplateVariables(template)).toEqual([expectedName]);
  }
  expect(renderPromptTemplate('{{hasOwnProperty}}{{timezone}}', VALUES)).toBe('Asia/Shanghai');
  expect(unknownPromptTemplateVariables('{{hasOwnProperty}}{{timezone}}')).toEqual(['hasOwnProperty']);
  expect(renderPromptTemplate('{{agent.model.length}}', VALUES)).toBe('');
  expect(unknownPromptTemplateVariables('{{agent.model.length}}')).toEqual(['agent.model.length']);
  expect(renderPromptTemplate('{{#ctx.is_group}}[{{.}}]{{/ctx.is_group}}', VALUES)).toBe('[]');
  expect(unknownPromptTemplateVariables('{{#ctx.is_group}}[{{.}}]{{/ctx.is_group}}')).toEqual(['.']);
  expect(renderPromptTemplate('{{#ctx.group_name}}[{{.}}]{{/ctx.group_name}}', VALUES)).toBe('[Surowan Group]');
  expect(unknownPromptTemplateVariables('{{#ctx.group_name}}[{{.}}]{{/ctx.group_name}}')).toEqual([]);
});

test('container and inverted sections follow the shared frame semantics', () => {
  const templates = [
    ['{{#ctx}}{{platform}}/{{group_name}}{{/ctx}}', 'telegram/Surowan Group'],
    ['{{#agent}}{{provider}}/{{model}}{{/agent}}', 'gateway/chat-model'],
    ['{{#vision}}{{provider}}:{{model}}{{/vision}}', 'vision-gateway:vision-model'],
    ['{{^ctx}}never{{/ctx}}', ''],
    ['{{^ctx.is_group}}no{{/ctx.is_group}}', ''],
    ['{{^ctx.is_playground}}yes{{/ctx.is_playground}}', 'yes'],
    ['{{^nope}}always{{/nope}}', 'always'],
    ['{{#nope}}skipped{{/nope}}', ''],
    ['{{#ctx.is_discord}}no{{/ctx.is_discord}}', ''],
    ['{{ ctx.is_group }}|{{ ctx.is_telegram }}|{{ ctx.group_name }}', 'true|true|Surowan Group'],
  ] as const;
  for (const [template, expected] of templates) {
    expect(renderPromptTemplate(template, VALUES), template).toBe(expected);
  }
  expect(unknownPromptTemplateVariables('{{^nope}}always{{/nope}}')).toEqual(['nope']);
  expect(unknownPromptTemplateVariables('{{#nope}}skipped{{/nope}}')).toEqual(['nope']);
  expect(
    renderPromptTemplate('{{#ctx.group_name}}shown{{/ctx.group_name}}', {
      ...VALUES,
      ctx: { ...VALUES.ctx, group_name: '' },
    }),
  ).toBe('');
});

function plainView(values: PromptTemplateValues) {
  return {
    agent: {
      provider: values.agent.provider,
      model: values.agent.model,
      nickname: values.agent.nickname ?? `${values.agent.provider} / ${values.agent.model}`,
    },
    vision: { provider: values.vision.provider, model: values.vision.model },
    timezone: values.timezone,
    ctx: { ...values.ctx },
  };
}

test('renderer matches mustache.js across the supported template corpus', () => {
  const view = plainView(VALUES);
  const allVariables =
    '{{ agent.nickname }}|{{ agent.provider }}|{{ agent.model }}|{{ vision.provider }}|{{ vision.model }}|{{ timezone }}|' +
    '{{ ctx.platform }}|{{ ctx.is_telegram }}|{{ ctx.is_discord }}|{{ ctx.is_playground }}|' +
    '{{ ctx.is_private }}|{{ ctx.is_group }}|{{ ctx.group_name }}';
  const templates = [
    allVariables,
    '{{{ timezone }}}|{{& agent.model }}|{{ timezone }}',
    'before\n{{#ctx.is_group}}\ninside\n{{/ctx.is_group}}\nafter',
    'before\n  {{#agent}}\n  {{provider}} / {{model}}\n  {{/agent}}\nafter',
    'before\n{{#ctx.is_discord}}\nnot shown\n{{/ctx.is_discord}}\nafter\n',
    'before\n{{^ctx.is_playground}}\nshown\n{{/ctx.is_playground}}\nafter',
    'A{{! inline comment }}B\n{{! standalone comment }}\nC',
    '{{=<% %>=}}Hello <% agent.model %>\n<%#ctx%>Yes <% group_name %><%/ctx%>',
    '{{#ctx}}{{#agent}}{{provider}}/{{model}}{{/agent}} in {{group_name}}{{/ctx}}',
    '{{#agent.model}}[{{.}}]{{/agent.model}} and {{^ctx.is_group}}hidden{{/ctx.is_group}}',
    '  {{ timezone }}  \n    {{ ctx.platform }}  \n',
  ];
  for (const template of templates) {
    const expected = Mustache.render(template, view, undefined, { escape: (value: unknown) => String(value) });
    expect(renderPromptTemplate(template, VALUES), template).toBe(expected);
    expect(unknownPromptTemplateVariables(template), template).toEqual([]);
  }
});

test('empty template names are malformed in every tag kind; empty comments stay valid', () => {
  for (const template of [
    '{{ }}',
    '{{& }}',
    '{{{ }}}',
    '{{# }}x{{/ }}',
    '{{^ }}x{{/ }}',
    '{{> }}',
    '{{#   }}x{{/   }}',
  ]) {
    expect(() => validatePromptTemplate(template, 'prompt'), template).toThrow('malformed template expression');
    expect(() => renderPromptTemplate(template, VALUES), template).toThrow('malformed template expression');
    expect(() => unknownPromptTemplateVariables(template), template).toThrow('malformed template expression');
  }
  expect(() => validatePromptTemplate('a{{! }}b', 'prompt')).not.toThrow();
  expect(renderPromptTemplate('a{{! }}b', VALUES)).toBe('ab');
});

test('unknownPromptTemplateVariables enforces the same nesting and syntax boundary', () => {
  const nested = (depth: number): string => `${'{{#ctx}}'.repeat(depth)}x${'{{/ctx}}'.repeat(depth)}`;
  expect(unknownPromptTemplateVariables(nested(32))).toEqual([]);
  expect(() => unknownPromptTemplateVariables(nested(33))).toThrow('malformed template expression');
  expect(() => unknownPromptTemplateVariables('{{#ctx}}x')).toThrow('malformed template expression');
});

test('parser diagnostics bound the authored reason and keep the position', () => {
  const huge = `{{#${'A'.repeat(65_536)}}}`;
  let message = '';
  try {
    validatePromptTemplate(huge, 'global prompt');
  } catch (error) {
    message = error instanceof Error ? error.message : String(error);
  }
  expect(message).toContain('global prompt contains a malformed template expression:');
  expect(message).toContain('…');
  expect(message).toMatch(/ at \d+$/);
  const reason = message.slice(message.indexOf(': ') + 2);
  expect([...reason].length).toBeLessThanOrEqual(160);
  expect(message).not.toContain('AAAA'.repeat(100));

  const hugeOverride = `{{#${'A'.repeat(65_531)}}}`;
  expect(hugeOverride).toHaveLength(65_536);
  expect(() => preparePromptOverride(hugeOverride, 'global')).toThrow(/malformed template expression:.*….* at \d+$/);
});

test('reported unknown names collapse whitespace and cap at 64 code points', () => {
  const long = `${'alpha\n\n  beta\tgamma '}${'word '.repeat(40)}`;
  const [name] = unknownPromptTemplateVariables(`{{ ${long} }}`);
  expect(name).toBeDefined();
  expect([...(name ?? '')]).toHaveLength(64);
  expect(name?.endsWith('…')).toBe(true);
  expect(name).toMatch(/^alpha beta gamma word word /);
  expect(name).not.toMatch(/[\n\t]| {2}/);
});

test('renders with HTML escaping off', () => {
  const values: PromptTemplateValues = {
    ...VALUES,
    vision: { provider: '<b>&"', model: '<i>' },
    ctx: { ...VALUES.ctx, group_name: '<群 & "名">' },
  };
  expect(renderPromptTemplate('{{ timezone }}|{{ vision.provider }}|{{ ctx.group_name }}', values)).toBe(
    'Asia/Shanghai|<b>&"|<群 & "名">',
  );
  expect(renderPromptTemplate('{{{ vision.model }}}|{{& vision.model }}', values)).toBe('<i>|<i>');
});

test('renders agent.nickname and falls back to provider / model', () => {
  expect(() => validatePromptTemplate('{{agent.nickname}}', 'system prompt')).not.toThrow();
  expect(
    renderPromptTemplate('{{agent.nickname}}', { ...VALUES, agent: { ...VALUES.agent, nickname: '常用聊天模型 A' } }),
  ).toBe('常用聊天模型 A');
  expect(renderPromptTemplate('{{agent.nickname}}', VALUES)).toBe('gateway / chat-model');
});

test('sections, inverted sections and relative names resolve against the context stack', () => {
  const template = [
    '{{#ctx.is_telegram}}TG{{/ctx.is_telegram}}',
    '{{#ctx.is_discord}}DC{{/ctx.is_discord}}',
    '{{^ctx.is_group}}private{{/ctx.is_group}}',
    '{{#ctx}}{{platform}}:{{group_name}}{{/ctx}}',
    '{{#agent}}{{provider}}/{{model}}{{/agent}}',
  ].join('|');
  expect(renderPromptTemplate(template, VALUES)).toBe('TG|||telegram:Surowan Group|gateway/chat-model');
  const privateDiscord: PromptTemplateValues = {
    ...VALUES,
    ctx: {
      platform: 'discord',
      is_telegram: false,
      is_discord: true,
      is_playground: false,
      is_private: true,
      is_group: false,
      group_name: '',
    },
  };
  expect(renderPromptTemplate(template, privateDiscord)).toBe('|DC|private|discord:|gateway/chat-model');
  expect(unknownPromptTemplateVariables(template)).toEqual([]);
});

test('existing variable-only templates render byte-identically to the old engine', () => {
  const samples = [
    '# Persona\nYou are {{ agent.nickname }} ({{agent.provider}} / {{agent.model}}).\n',
    'Vision: {{ vision.provider }} | {{vision.model}}\nTime: {{ timezone }}\n',
    '{{agent.nickname}}{{agent.provider}}{{agent.model}}{{vision.provider}}{{vision.model}}{{timezone}}',
    'No variables here — braces { stay }, and <b>&" stay literal.\n',
    '{{ agent.provider }} / {{ agent.model }} / {{ vision.provider }} / {{ vision.model }} / {{ timezone }}',
  ];
  for (const sample of samples) {
    expect(renderPromptTemplate(sample, VALUES)).toBe(legacyRender(sample, VALUES));
  }
  expect(
    renderPromptTemplate('{{ agent.nickname }}', { ...VALUES, agent: { ...VALUES.agent, nickname: 'Nick' } }),
  ).toBe('Nick');
});

test('renders only operator templates and keeps the global and group precedence', () => {
  const prompt = composeAgentPrompt({ ...LAYERS, prefix: '{{agent.model}}' }, VALUES);
  expect(prompt.startsWith('{{agent.model}}\n\n')).toBe(true);
  expect(prompt.endsWith('\n\nglobal chat-model\n\ngroup Asia/Shanghai')).toBe(true);
});

test('prompt overrides reject NUL, BOM, malformed templates, oversized text and an empty global layer', () => {
  const code = (action: () => unknown): string => {
    try {
      action();
    } catch (error) {
      if (error instanceof PromptOverrideError) {
        return error.code;
      }
      throw error;
    }
    throw new Error('expected PromptOverrideError');
  };
  expect(code(() => preparePromptOverride('a\u0000b', 'global'))).toBe('replay_prompt_invalid');
  expect(code(() => preparePromptOverride('a\uFEFFb', 'global'))).toBe('replay_prompt_invalid');
  // Unknown names are not rejected: they render empty and raise a warning.
  expect(preparePromptOverride('{{agent.api_key}}', 'global')).toBe('{{agent.api_key}}');
  expect(code(() => preparePromptOverride('{{agent.model', 'group'))).toBe('replay_prompt_invalid');
  expect(code(() => preparePromptOverride('{{#ctx}}{{/ctx.is_group}}', 'global'))).toBe('replay_prompt_invalid');
  const deep = `${'{{#ctx}}'.repeat(33)}x${'{{/ctx}}'.repeat(33)}`;
  expect(() => preparePromptOverride(deep, 'global')).toThrow(
    'global prompt contains a malformed template expression: section nesting exceeds 32',
  );
  expect(code(() => preparePromptOverride(deep, 'global'))).toBe('replay_prompt_invalid');
  expect(code(() => preparePromptOverride('x'.repeat(65_537), 'global'))).toBe('replay_prompt_too_large');
  expect(code(() => preparePromptOverride('', 'global'))).toBe('replay_prompt_empty');
  expect(code(() => preparePromptOverride('<!-- only a note -->', 'global'))).toBe('replay_prompt_empty');
  // The cap itself is accepted.
  expect(preparePromptOverride('x'.repeat(65_536), 'global')).toHaveLength(65_536);
  // Validation ignores annotations, but the override keeps them as authored.
  expect(preparePromptOverride('Kind.<!-- {{agent.api_key}} -->', 'global')).toBe('Kind.<!-- {{agent.api_key}} -->');
});

test('composition strips HTML comments from the operator layers only', () => {
  const prompt = composeAgentPrompt(
    {
      prefix: 'fixed <!-- runtime text is not an operator annotation -->',
      global: '# Persona\n<!-- {{agent.api_key}} is a note, not a template -->\nglobal {{agent.model}}',
      group: '<!-- this chat has no instructions yet -->',
    },
    VALUES,
  );
  const stripped = {
    prefix: 'fixed <!-- runtime text is not an operator annotation -->',
    global: '# Persona\nglobal {{agent.model}}',
    group: '',
  };
  expect(prompt).toBe(composeAgentPrompt(stripped, VALUES));
  expect(prompt).not.toContain('is a note');
  expect(prompt).not.toContain('no instructions yet');
  expect(prompt.endsWith('# Persona\nglobal chat-model')).toBe(true);
  // A layer that is nothing but comments adds no persona header on its own.
  expect(composeAgentPrompt({ prefix: 'fixed', global: '<!-- todo -->', group: '' }, VALUES)).toBe('fixed');
});
