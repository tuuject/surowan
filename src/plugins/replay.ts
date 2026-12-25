import type { AgentAssetSummary, AgentPromptAsset } from '@surowan/image-service';
import type { Static, TSchema } from 'typebox';
import type { RawConfig } from '../platform/config/index.ts';
import type { AgentPlugin } from './plugin.ts';

/**
 * How plugins answer their own tools while a past scene is replayed.
 *
 * A replay never reaches a production executor: a tool nobody simulates is
 * refused. The replay itself checks the input, records the call and wraps the
 * answer; a plugin only supplies what its tool would have said.
 */

/** The agent-visible image libraries in full, as they stand at the moment of the call. */
export interface ImageLibraries {
  readonly agentAssetLibrary: () => readonly AgentAssetSummary[];
  /** Includes the prompt texts, which a search matches but only previews. */
  readonly agentPromptLibrary: () => readonly AgentPromptAsset[];
}

export interface SimulationScope {
  /** The configuration the scene runs under. */
  readonly config: RawConfig;
  /** Every capability the scene may call. Load nothing for a tool that is not among them. */
  readonly tools: ReadonlySet<string>;
  /** Absent when the host runs without image generation. */
  readonly imageLibraries?: ImageLibraries;
}

export interface SimulatedResult {
  readonly text: string;
  readonly details: unknown;
}

/**
 * One simulated tool, erased for the shared map: `run` only ever receives input
 * that passed `parameters`, so `never` as its parameter is safe here.
 */
export interface SimulatedTool {
  readonly parameters: TSchema;
  /** Synchronous on purpose: a simulation answers from memory. */
  readonly run: (input: never) => SimulatedResult;
}

/**
 * Called once per replay, before its first model request. State the simulated
 * tools share lives in the closure, so it starts empty every time.
 */
export type SimulateTools = (scope: SimulationScope) => Readonly<Record<string, SimulatedTool>>;

/** Types `run` by the schema its input is checked against. */
export function simulated<T extends TSchema>(parameters: T, run: (input: Static<T>) => SimulatedResult): SimulatedTool {
  return { parameters, run };
}

/** Joins the plugins' simulations by tool name; a name has exactly one owner. */
export function collectSimulations(
  plugins: readonly AgentPlugin[],
  scope: SimulationScope,
): ReadonlyMap<string, SimulatedTool> {
  const tools = new Map<string, SimulatedTool>();
  for (const plugin of plugins) {
    for (const [name, tool] of Object.entries(plugin.simulate?.(scope) ?? {})) {
      if (tools.has(name)) {
        throw new Error(`Plugin ${plugin.id} simulates ${name}, which another plugin already simulates`);
      }
      tools.set(name, tool);
    }
  }
  return tools;
}
