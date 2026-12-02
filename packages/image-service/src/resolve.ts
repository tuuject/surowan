import type { ImageService, PromptService } from './assets.ts';
import {
  assertGenerationFitsCapability,
  type GenerationInput,
  type GenerationSnapshot,
  type ImageAsset,
  imageReferenceLabel,
  MAX_PROMPT_LENGTH,
  type ModelDefinition,
  type PromptAsset,
  type Reference,
  scanReferences,
} from './contracts.ts';
import { inputError } from './errors.ts';
import { ADAPTER_VERSION } from './openrouter.ts';

export type ResolveDeps = {
  prompts: PromptService;
  images: ImageService;
  configVersion: string;
};

/**
 * Resolve the text before fetching image rows. Inline images are numbered by first appearance;
 * explicit input images always follow them and never change the text. This lets the bridge use
 * the same expansion before it has converted any uploaded conversation media.
 */
export function expandPrompt(text: string, prompts: Pick<PromptService, 'get'>) {
  let references: Reference[];
  try {
    references = scanReferences(text);
  } catch {
    throw inputError('malformed_reference', '素材引用语法损坏；请使用 {{prompt:UUID}} 或 {{image:UUID}}');
  }

  const promptAssets = new Map<string, PromptAsset>();
  const imageOrdinals = new Map<string, number>();
  let result = '';
  function append(segment: string): void {
    if (result.length + segment.length > MAX_PROMPT_LENGTH) {
      throw inputError('prompt_too_long', `展开后的提示词不能超过 ${MAX_PROMPT_LENGTH} 字符`);
    }
    result += segment;
  }

  let cursor = 0;
  for (const reference of references) {
    append(text.slice(cursor, reference.start));
    if (reference.kind === 'prompt') {
      let asset = promptAssets.get(reference.id);
      if (asset === undefined) {
        const found = prompts.get(reference.id);
        if (found === null) {
          throw inputError('missing_reference', '引用的 Prompt 素材不存在');
        }
        if (found.deletedAt !== null) {
          throw inputError('missing_reference', '引用的 Prompt 素材已归档');
        }
        if (found.body.includes('{{') || found.body.includes('}}')) {
          throw inputError('recursive_reference', 'Prompt 素材包含引用语法，Phase 1 不支持递归引用');
        }
        promptAssets.set(reference.id, found);
        asset = found;
      }
      // Repeated references count every time, but their text is read only once.
      append(asset.body);
    } else {
      let label = imageOrdinals.get(reference.id);
      if (label === undefined) {
        label = imageOrdinals.size + 1;
        imageOrdinals.set(reference.id, label);
      }
      // Keep the label delimited from adjacent ASCII digits: `{{image:…}}2` is not "图 12".
      const leading = reference.start > 0 && isAsciiDigit(text.charCodeAt(reference.start - 1)) ? ' ' : '';
      const trailing = reference.end < text.length && isAsciiDigit(text.charCodeAt(reference.end)) ? ' ' : '';
      append(leading + imageReferenceLabel(label) + trailing);
    }
    cursor = reference.end;
  }
  append(text.slice(cursor));
  if (result.trim().length === 0) {
    throw inputError('empty_prompt', '解析后的 Prompt 不能为空');
  }
  return {
    resolvedPrompt: result,
    promptAssets: [...promptAssets.values()],
    inlineImageIds: [...imageOrdinals.keys()],
  };
}

/** The label's own digits are ASCII; only those can fuse with a slot number. */
function isAsciiDigit(code: number): boolean {
  return code >= 0x30 && code <= 0x39;
}

/** Snapshot the resolved text and the referenced assets before accepting paid work. */
export function resolveSnapshot(deps: ResolveDeps, input: GenerationInput, model: ModelDefinition): GenerationSnapshot {
  const { resolvedPrompt, promptAssets, inlineImageIds } = expandPrompt(input.authoredPrompt, deps.prompts);
  const inline = new Set(inlineImageIds);
  const imageIds = new Set([...inlineImageIds, ...input.inputImages]);
  const imageAssets: ImageAsset[] = [];
  for (const id of imageIds) {
    const kind = inline.has(id) ? '图片素材' : '输入图片';
    const asset = deps.images.get(id);
    if (asset === null) {
      throw inputError('missing_reference', `引用的${kind}不存在`);
    }
    if (asset.deletedAt !== null) {
      throw inputError('missing_reference', `引用的${kind}已归档`);
    }
    imageAssets.push(asset);
  }

  // Capability checks report unsupported intent explicitly rather than simulating it.
  try {
    assertGenerationFitsCapability(model, input);
  } catch (error) {
    throw inputError('unsupported_capability', error instanceof Error ? error.message : '生成意图超出模型能力');
  }
  if (imageAssets.length > 0 && !model.capabilities.imageInput) {
    throw inputError('image_input_unsupported', '模型不支持输入图片');
  }
  if (imageAssets.length > model.capabilities.maxInputImages) {
    throw inputError('too_many_input_images', `输入图片数量超过模型上限（${model.capabilities.maxInputImages}）`);
  }

  return {
    schemaVersion: 1,
    authored: input,
    resolvedPrompt,
    finalPrompt: resolvedPrompt,
    promptAssets: promptAssets.map(({ agentVisible: _agentVisible, ...asset }) => asset),
    imageAssets,
    model,
    configVersion: deps.configVersion,
    requestSemantics: {
      adapterVersion: ADAPTER_VERSION,
      calls: input.outputCount,
      imagesPerCall: 1,
      appendedInstructions: [],
    },
  };
}
