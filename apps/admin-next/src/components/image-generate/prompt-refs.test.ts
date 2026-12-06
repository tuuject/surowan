import { describe, expect, test } from 'vitest';
import { referencedIds, seedPromptWithImages } from './prompt-refs.ts';

/**
 * How `seedPromptWithImages` can fail, written before the code:
 * - no images, or all images already inline: the prompt must come back byte for byte;
 * - a non-inline image is dropped, or appended out of snapshot order;
 * - an inline id written in uppercase hex is treated as missing and appended a second time;
 * - the same image listed twice in the snapshot, or twice inline, yields a duplicate token;
 * - a `{{prompt:<id>}}` token with an image's id is mistaken for an inline image;
 * - trailing whitespace glues the token to the text, or leaves a ragged blank gap;
 * - an empty prompt starts with a stray blank line.
 */
const A = '11111111-1111-4111-8111-111111111111';
const B = '22222222-2222-4222-8222-222222222222';
const C = '33333333-3333-4333-8333-333333333333';

describe('seedPromptWithImages', () => {
  test('returns the prompt unchanged without images', () => {
    expect(seedPromptWithImages('draw a cat  \n', [])).toBe('draw a cat  \n');
  });

  test('returns the prompt unchanged when every image is already inline', () => {
    const prompt = `blend {{image:${B}}} into {{image:${A}}}\n`;
    expect(seedPromptWithImages(prompt, [B, A])).toBe(prompt);
  });

  test('appends non-inline images in snapshot order, one per line', () => {
    const out = seedPromptWithImages(`use {{image:${A}}}`, [A, B, C]);
    expect(out).toBe(`use {{image:${A}}}\n{{image:${B}}}\n{{image:${C}}}`);
    expect(referencedIds(out, 'image')).toEqual([A, B, C]);
  });

  test('matches inline ids case-insensitively', () => {
    const upper = A.toUpperCase();
    const prompt = `use {{image:${upper}}}`;
    expect(seedPromptWithImages(prompt, [A])).toBe(prompt);
    expect(seedPromptWithImages(prompt, [A, B])).toBe(`${prompt}\n{{image:${B}}}`);
  });

  test('does not repeat an image that is inline twice', () => {
    const prompt = `{{image:${A}}} and again {{image:${A}}}`;
    expect(seedPromptWithImages(prompt, [A, B])).toBe(`${prompt}\n{{image:${B}}}`);
  });

  test('appends an asset listed twice only once', () => {
    expect(seedPromptWithImages('x', [B, B.toUpperCase()])).toBe(`x\n{{image:${B}}}`);
  });

  test('keeps prompt tokens untouched and does not count them as inline images', () => {
    const prompt = `style {{prompt:${A}}}`;
    expect(seedPromptWithImages(prompt, [A])).toBe(`${prompt}\n{{image:${A}}}`);
  });

  test('trims trailing whitespace only when appending', () => {
    expect(seedPromptWithImages('text \n\n', [A])).toBe(`text\n{{image:${A}}}`);
  });

  test('an empty prompt yields only the tokens', () => {
    expect(seedPromptWithImages('', [A, B])).toBe(`{{image:${A}}}\n{{image:${B}}}`);
  });
});
