import { describe, expect, test } from 'vitest';
import { type EditableCredential, type EditableModel, formContent } from './shared.ts';

const stored: EditableCredential = {
  key: 'a',
  name: 'openrouter',
  saved: true,
  draft: { mode: 'new', value: '', name: '' },
};
const blank: EditableCredential = { key: 'b', name: '', saved: false, draft: { mode: 'new', value: '', name: '' } };
const model = { key: 'm', id: 'x/y', name: 'Y', provider: 'openrouter', description: '' } as unknown as EditableModel;

describe('the image form content an edit is measured against', () => {
  test('React keys, blank rows and empty descriptions are not content', () => {
    expect(formContent(true, [stored, blank], [model])).toEqual(
      formContent(true, [{ ...stored, key: 'other' }], [{ ...model, key: 'other', description: '  ' }]),
    );
  });

  test('a typed key, a named row without its key and a description are', () => {
    const before = formContent(true, [stored], [model]);
    const typed: EditableCredential = { ...stored, draft: { mode: 'new', value: 'sk', name: '' } };
    expect(formContent(true, [typed], [model])).not.toEqual(before);
    expect(formContent(true, [stored, { ...blank, name: 'second' }], [model])).not.toEqual(before);
    expect(formContent(true, [stored], [{ ...model, description: 'fast' }])).not.toEqual(before);
  });

  test('a disabled service only has its switch', () => {
    expect(formContent(false, [stored], [model])).toEqual({ enabled: false });
  });
});
