import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { type ChatLanguage, usesChineseDocumentation } from './chat-language.ts';

// Baked from the user manuals into src/platform/prompts/2-product-knowledge.{en,zh}.md
// with the matching skill under skills/surowan-dev-bake-product-knowledge*/.
export const PRODUCT_KNOWLEDGE_EN = readFileSync(
  join(import.meta.dirname, 'prompts', '2-product-knowledge.en.md'),
  'utf8',
).trim();

export const PRODUCT_KNOWLEDGE_ZH = readFileSync(
  join(import.meta.dirname, 'prompts', '2-product-knowledge.zh.md'),
  'utf8',
).trim();

/** The baked product knowledge partition for one Chat language. */
export function productKnowledgeFor(language: ChatLanguage): string {
  return usesChineseDocumentation(language) ? PRODUCT_KNOWLEDGE_ZH : PRODUCT_KNOWLEDGE_EN;
}
