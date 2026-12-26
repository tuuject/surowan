import { randomUUID } from 'node:crypto';
import {
  type AgentAssetSummary,
  type AgentPromptAsset,
  listSchema,
  modelDefinitionSchema,
  type PublicModel,
  toAgentPromptSummary,
} from '@surowan/image-service';
import type { RawConfig } from '../../platform/config/index.ts';
import { type SimulatedResult, type SimulateTools, simulated } from '../replay.ts';
import {
  agentAssetPage,
  ImageGenerateInputSchema,
  imageModelPage,
  ListImageModelsInputSchema,
  PROMPT_ASSET_OVERSIZED,
  SearchImageAssetsInputSchema,
} from './image.ts';

/** Named in the answer when the model did not choose one; no such model exists. */
const SIMULATED_MODEL_ID = 'replay';
const DEFAULT_OUTPUT_COUNT = 1;

/** The agent-visible libraries in full, as they stand at the moment of the call. */
export interface ImageLibraries {
  readonly agentAssetLibrary: () => readonly AgentAssetSummary[];
  /** Includes the prompt texts, which a search matches but only previews. */
  readonly agentPromptLibrary: () => readonly AgentPromptAsset[];
}

/**
 * The image tools without a bridge or a provider: a generation is only
 * acknowledged, and both searches page the libraries as they stood when the
 * replay started. Without `libraries` the searches find nothing.
 */
export function simulateImageTools(libraries?: ImageLibraries): SimulateTools {
  return ({ config, tools }) => {
    const images = tools.has('search_image_assets') ? (libraries?.agentAssetLibrary() ?? []) : [];
    const prompts = tools.has('search_prompt_assets') ? (libraries?.agentPromptLibrary() ?? []) : [];
    return simulatedTools(publicImageModels(config), images, prompts);
  };
}

function simulatedTools(
  models: readonly PublicModel[],
  images: readonly AgentAssetSummary[],
  prompts: readonly AgentPromptAsset[],
): ReturnType<SimulateTools> {
  return {
    image_generate: simulated(ImageGenerateInputSchema, (input) => {
      const generationId = randomUUID();
      const modelId = input.model_id ?? SIMULATED_MODEL_ID;
      const outputCount = input.output_count ?? DEFAULT_OUTPUT_COUNT;
      return {
        text: `Generation ${generationId} submitted on model ${modelId} (${outputCount} output(s)). The result arrives as a completion receipt; do not claim the image exists before then.`,
        details: { generation_id: generationId, model_id: modelId, output_count: outputCount, replayed: false },
      };
    }),
    list_image_models: simulated(ListImageModelsInputSchema, ({ offset }) => asResult(imageModelPage(models, offset))),
    search_image_assets: simulated(SearchImageAssetsInputSchema, (input) => {
      const found = searchReplayImageAssets(images, input.q ?? '');
      return asResult(
        agentAssetPage(
          pageOf(found, (asset) => asset),
          input.offset,
        ),
      );
    }),
    search_prompt_assets: simulated(SearchImageAssetsInputSchema, (input) => {
      // Shares the live search's safe-integer bounds.
      const { q, offset } = listSchema.parse(input);
      const query = foldAscii(q);
      const found = prompts.filter((asset) =>
        [asset.name, asset.description, asset.category, asset.body].some((field) => foldAscii(field).includes(query)),
      );
      return asResult(agentAssetPage(pageOf(found, toAgentPromptSummary), offset, PROMPT_ASSET_OVERSIZED));
    }),
  };
}

function asResult(page: object): SimulatedResult {
  return { text: JSON.stringify(page), details: page };
}

/** `project` runs on the requested page only: it cuts a preview out of every prompt text. */
function pageOf<T, Item>(found: readonly T[], project: (entry: T) => Item) {
  return (offset: number, limit: number) => ({
    items: found.slice(offset, offset + limit).map(project),
    total: found.length,
  });
}

/** SQLite's LIKE, which the live prompt search uses, folds ASCII letters only. */
function foldAscii(text: string): string {
  return text.replace(/[A-Z]/g, (letter) => letter.toLowerCase());
}

/**
 * Replay of the live image-asset list search: split on whitespace, prefer assets
 * that match every term, otherwise keep assets that match any term and rank
 * those by how many terms they hit. Library order is recency, matching the live
 * tie-break.
 */
function searchReplayImageAssets(images: readonly AgentAssetSummary[], q: string): AgentAssetSummary[] {
  const terms = [...new Set(q.split(/\s+/u).filter((term) => term !== ''))];
  if (terms.length === 0) {
    return [...images];
  }
  const scored = images.map((asset, index) => ({
    asset,
    index,
    hits: terms.filter((term) => imageAssetTermHits(asset, term)).length,
  }));
  const all = scored.filter((row) => row.hits === terms.length);
  const chosen = all.length > 0 ? all : scored.filter((row) => row.hits > 0);
  if (all.length === 0) {
    chosen.sort((left, right) => right.hits - left.hits || left.index - right.index);
  }
  return chosen.map((row) => row.asset);
}

function imageAssetTermHits(asset: AgentAssetSummary, term: string): boolean {
  const needle = term.toLowerCase();
  return [asset.name, asset.description, asset.category, asset.keywords].some((field) =>
    field.toLowerCase().includes(needle),
  );
}

/** The configured models without their credential references; an invalid list counts as empty. */
function publicImageModels(config: RawConfig): PublicModel[] {
  const parsed = modelDefinitionSchema.array().safeParse(config.image?.models ?? []);
  if (!parsed.success) {
    return [];
  }
  return parsed.data.map((model) => ({
    id: model.id,
    name: model.name,
    provider: model.provider,
    upstreamModel: model.upstreamModel,
    providerTag: model.providerTag,
    capabilities: model.capabilities,
    ...(model.description === undefined ? {} : { description: model.description }),
  }));
}
