/**
 * A background plugin written the way a future one would be: it imports the
 * plugin contract and nothing else of the core. It delegates to in-memory jobs
 * the test drives by hand, which stand in for an external execution environment.
 */
import Type from 'typebox';
import { capability } from '../../src/capabilities/execute-tool.ts';
import { definePlugin } from '../../src/plugins/plugin.ts';
import type { PluginHost, ServiceInvocationScope } from '../../src/plugins/service.ts';

export interface WorkerJob {
  readonly taskId: bigint;
  readonly conversationId: bigint;
  readonly brief: string;
}

export interface WorkerProbe {
  readonly jobs: WorkerJob[];
  /** Payloads of tasks a previous process left waiting. */
  readonly interrupted: unknown[];
  host: PluginHost | undefined;
  scope: ServiceInvocationScope | undefined;
  stopped: number;
}

export const WORKER_ID = 'worker';

export function createWorkerPlugin() {
  const probe: WorkerProbe = { jobs: [], interrupted: [], host: undefined, scope: undefined, stopped: 0 };
  const plugin = definePlugin({
    id: WORKER_ID,
    hosts: ['telegram'],
    service: (host) => {
      probe.host = host;
      for (const task of host.tasks.waiting()) {
        probe.interrupted.push(task.payload);
        host.tasks.inConversation(task.conversationId).fail(task.id, { code: 'interrupted' });
      }
      return {
        capabilities: (scope) => {
          probe.scope = scope;
          return [
            capability(
              {
                name: 'delegate_work',
                label: 'Delegate work',
                description: 'Hands a task to the worker and returns at once.',
                parameters: Type.Object({ brief: Type.String() }),
                execute: async (toolCallId, input) => {
                  const { brief } = input as { brief: string };
                  const started = scope.audit.start(toolCallId, 'delegate_work', JSON.stringify({ brief }), true);
                  const { taskId } = scope.tasks.create({ payload: { brief } });
                  probe.jobs.push({ taskId, conversationId: scope.context.conversationId, brief });
                  const text = `accepted as task ${taskId}`;
                  started.succeed(text);
                  return { content: [{ type: 'text', text }], details: {} };
                },
              },
              true,
            ),
          ];
        },
        handleRequest: async ({ request, path, actor }) =>
          request.method === 'GET' && path.join('/') === 'jobs'
            ? Response.json({ actor, jobs: probe.jobs.map((job) => job.brief) })
            : undefined,
        stop: () => {
          probe.stopped += 1;
        },
      };
    },
  });
  return { plugin, probe };
}
