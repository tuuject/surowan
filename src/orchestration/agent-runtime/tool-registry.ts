/**
 * A tool registry as the model pays for it: what its definitions cost, the
 * limits it has to stay within, and the record of it an invocation keeps.
 */
import { createHash } from 'node:crypto';
import type { AgentTool } from '@earendil-works/pi-agent-core';
import { eq } from 'drizzle-orm';
import { estimateTextTokens } from '../../platform/token-estimate.ts';
import { invocations } from '../../store/schema/index.ts';
import type { RuntimeServices } from './types.ts';

const MAX_TOOLS = 64;

/** The most tokens the tool definitions may take of one context window. */
export function toolRegistryTokenLimit(contextWindow: number): number {
  return contextWindow * 0.1;
}

/** The exact definition string every tool estimate reads. */
function toolDefinitionJson(tool: AgentTool): string {
  return JSON.stringify({
    name: tool.name,
    description: tool.description,
    parameters: tool.parameters,
  });
}

export function estimateToolDefinitionTokens(tool: AgentTool): number {
  return estimateTextTokens(toolDefinitionJson(tool));
}

export function estimateToolRegistryTokens(tools: readonly AgentTool[]): number {
  return tools.reduce((total, tool) => total + estimateToolDefinitionTokens(tool), 0);
}

/** Character count for the injection character budget, not a token estimate. */
export function estimateToolRegistryCharacters(tools: readonly AgentTool[]): number {
  return tools.reduce((total, tool) => total + toolDefinitionJson(tool).length, 0);
}

export function validateToolRegistry(tools: readonly AgentTool[], contextWindow: number): void {
  if (tools.length > MAX_TOOLS) {
    throw new Error(`Tool registry has ${tools.length} tools; maximum is ${MAX_TOOLS}`);
  }
  if (estimateToolRegistryTokens(tools) > toolRegistryTokenLimit(contextWindow)) {
    throw new Error('Tool registry exceeds 10% of the model context window');
  }
  const names = new Set<string>();
  for (const tool of tools) {
    if (names.has(tool.name)) {
      throw new Error(`Duplicate tool name: ${tool.name}`);
    }
    names.add(tool.name);
  }
}

export function recordToolRegistry(services: RuntimeServices, invocationId: bigint, tools: readonly AgentTool[]): void {
  const toolRegistryHash = createHash('sha256').update(tools.map(toolDefinitionJson).join('\n')).digest('hex');
  const toolRegistry = tools.map((tool) => ({ name: tool.name, label: tool.label, description: tool.description }));
  services.store.orm
    .update(invocations)
    .set({ toolRegistryHash, toolRegistryJson: JSON.stringify(toolRegistry) })
    .where(eq(invocations.id, invocationId))
    .run();
}
