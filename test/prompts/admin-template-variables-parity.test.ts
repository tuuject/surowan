import { expect, test } from 'vitest';
import { PROMPT_TEMPLATE_KEYS, validatePromptTemplate } from '../../src/platform/prompt-template.ts';
import {
  TEMPLATE_VARIABLES,
  templateVariableToken,
} from '../../apps/admin-next/src/components/prompts/template-variables.ts';

// The Admin panel keeps its own copy of the template variables it offers for
// insertion (the panel bundle cannot import server code), so this test is the
// drift guard: every server key must be listed exactly once, and every token
// the panel inserts must pass the server validator.

test('the admin template variables mirror the server keys', () => {
  const adminKeys = TEMPLATE_VARIABLES.map((variable) => variable.key);
  expect(new Set(adminKeys).size).toBe(adminKeys.length);
  expect([...adminKeys].sort()).toEqual([...PROMPT_TEMPLATE_KEYS].sort());
});

test('every inserted token is accepted by the prompt template validator', () => {
  for (const variable of TEMPLATE_VARIABLES) {
    const token = templateVariableToken(variable.key);
    expect(token).toBe(`{{ ${variable.key} }}`);
    expect(() => validatePromptTemplate(token, 'prompt')).not.toThrow();
  }
});
