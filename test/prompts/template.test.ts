import { expect, test } from 'vitest';
import { composeAgentPrompt, preparePromptOverride, PromptOverrideError } from '../../src/platform/agent-prompt.ts';
import { renderPromptTemplate, validatePromptTemplate } from '../../src/platform/prompt-template.ts';

test('rejects unsupported and malformed expressions', () => {
  expect(() => validatePromptTemplate('{{agent.api_key}}', 'system prompt')).toThrow('unsupported template variable');
  expect(() => validatePromptTemplate('{{agent.model', 'system prompt')).toThrow('malformed template expression');
});

const LAYERS = {
  prefix: 'fixed prefix',
  global: 'global {{agent.model}}',
  group: 'group {{timezone}}',
};
const VALUES = {
  agent: { provider: 'gateway', model: 'chat-model' },
  vision: { provider: 'vision-gateway', model: 'vision-model' },
  timezone: 'Asia/Shanghai',
};

test('renders agent.nickname and falls back to provider / model', () => {
  expect(() => validatePromptTemplate('{{agent.nickname}}', 'system prompt')).not.toThrow();
  expect(
    renderPromptTemplate('{{agent.nickname}}', { ...VALUES, agent: { ...VALUES.agent, nickname: '常用聊天模型 A' } }),
  ).toBe('常用聊天模型 A');
  expect(renderPromptTemplate('{{agent.nickname}}', VALUES)).toBe('gateway / chat-model');
});

test('renders only operator templates and keeps the global and group precedence', () => {
  const prompt = composeAgentPrompt({ ...LAYERS, prefix: '{{agent.model}}' }, VALUES);
  expect(prompt.startsWith('{{agent.model}}\n\n')).toBe(true);
  expect(prompt.endsWith('\n\nglobal chat-model\n\ngroup Asia/Shanghai')).toBe(true);
});

test('prompt overrides reject NUL, BOM, unknown variables, oversized text and an empty global layer', () => {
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
  expect(code(() => preparePromptOverride('{{agent.api_key}}', 'global'))).toBe('replay_prompt_invalid');
  expect(code(() => preparePromptOverride('{{agent.model', 'group'))).toBe('replay_prompt_invalid');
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
