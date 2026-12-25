import { expect, test } from 'vitest';
import {
  TEMPLATE_VARIABLES,
  templateVariableInsertion,
  templateVariableLabel,
} from '../../apps/admin-next/src/components/prompts/template-variables.ts';
import {
  PROMPT_TEMPLATE_KEYS,
  unknownPromptTemplateVariables,
  validatePromptTemplate,
} from '../../src/platform/prompt/template.ts';

// The Admin panel keeps its own copy of the template variables it offers for
// insertion (the panel bundle cannot import server code), so this test is the
// drift guard: every server path must be listed exactly once, and every token
// or section snippet the panel inserts must parse and resolve every name.

test('the admin template variables mirror the server keys', () => {
  const adminKeys = TEMPLATE_VARIABLES.map((variable) => variable.key);
  expect(new Set(adminKeys).size).toBe(adminKeys.length);
  expect([...adminKeys].sort()).toEqual([...PROMPT_TEMPLATE_KEYS].sort());
});

test('every inserted token or section snippet is valid and has no unknown names', () => {
  for (const variable of TEMPLATE_VARIABLES) {
    const insertion = templateVariableInsertion(variable);
    const snippet =
      insertion.kind === 'wrap'
        ? `${insertion.before}${templateVariableLabel(variable).includes('…') ? 'body' : ''}${insertion.after}`
        : insertion.text;
    expect(templateVariableLabel(variable).length).toBeGreaterThan(0);
    expect(() => validatePromptTemplate(snippet, 'prompt')).not.toThrow();
    expect(unknownPromptTemplateVariables(snippet)).toEqual([]);
    if (insertion.kind === 'insert') {
      expect(insertion.text).toBe(`{{ ${variable.key} }}`);
    } else {
      expect(insertion.before).toBe(`{{#${variable.key}}}`);
      expect(insertion.after).toBe(`{{/${variable.key}}}`);
    }
  }
});
