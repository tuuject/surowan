import { CONFIG_WRITE_STATUS, readConfigFile } from '../../../admin-api/config-file.ts';
import { json, readJsonObject, redact, requiredRevision, revisionRequired } from '../../../admin-api/http.ts';
import type { ConfigController, ConfigEdit } from '../../../platform/config/write.ts';
import type { AgentModelSwitcher } from '../../../platform/models/switch.ts';
import type { SecretStore } from '../../../platform/secrets.ts';
import { resolveToolModel } from '../../../platform/tool-model.ts';

export interface ToolModelAdminDeps {
  readonly configReloader: ConfigController | undefined;
  readonly secrets: SecretStore | undefined;
  readonly modelSwitcher: AgentModelSwitcher | undefined;
}

/** The panel's view of the auxiliary model: the selection plus whether it inherits. */
function toolModelView(config: Parameters<typeof resolveToolModel>[0]): {
  readonly provider: string | null;
  readonly model: string | null;
  readonly thinking_level: string | null;
  readonly inherited: boolean;
} {
  const selection = resolveToolModel(config);
  return {
    provider: selection?.provider ?? null,
    model: selection?.model ?? null,
    thinking_level: selection?.thinkingLevel ?? null,
    inherited: selection?.inherited ?? true,
  };
}

/** `PUT /api/tool-model`: the system-wide auxiliary model, whatever feature runs on it. */
export function createToolModelAdminHandler(deps: ToolModelAdminDeps) {
  const { configReloader, secrets, modelSwitcher } = deps;

  const writeToolModel = async (request: Request): Promise<Response> => {
    const reloader = configReloader;
    if (reloader === undefined) {
      return json({ error: 'tool_model_unavailable', message: 'Configuration reloading is not wired' }, 503);
    }
    const revision = requiredRevision(request);
    if (revision === null) {
      return revisionRequired();
    }
    const body = await readJsonObject(request);
    const { loaded, revision: currentRevision } = await readConfigFile(reloader, secrets);
    if (revision !== currentRevision) {
      return json({ error: 'config_conflict', message: 'The configuration file changed; reload before editing' }, 409);
    }
    let edits: readonly ConfigEdit[];
    if (body.inherit === true) {
      edits = loaded.fileConfig.tool_model === undefined ? [] : [{ path: ['tool_model'], value: undefined }];
    } else if (
      typeof body.provider === 'string' &&
      typeof body.model === 'string' &&
      typeof body.thinking_level === 'string'
    ) {
      const switcher = modelSwitcher;
      if (switcher === undefined) {
        return json({ error: 'tool_model_unavailable', message: 'Model switching is not wired' }, 503);
      }
      try {
        switcher.option(body.provider, body.model);
      } catch (error) {
        const code = error instanceof Error && error.name === 'ModelSwitchError' ? 'unknown_model' : 'invalid_body';
        return json({ error: code, message: redact(secrets, error) }, 400);
      }
      edits = [
        {
          path: ['tool_model'],
          value: { provider: body.provider, model: body.model, thinking_level: body.thinking_level },
        },
      ];
    } else {
      return json(
        { error: 'invalid_body', message: 'Expected { inherit: true } or { provider, model, thinking_level }' },
        400,
      );
    }
    const result = await reloader.writeAndApply(edits, revision);
    if (!result.ok) {
      const message = result.fileWritten
        ? `config.jsonc was updated but not applied: ${result.message}`
        : result.message;
      return json({ error: result.code, message }, CONFIG_WRITE_STATUS[result.code] ?? 409);
    }
    const view = await readConfigFile(reloader, secrets);
    return json({
      ...toolModelView(view.loaded.config),
      revision: view.revision,
      apply: { applied: result.applied, restart_required: result.restartRequired, outside_serve: result.outsideServe },
    });
  };

  return {
    async handle(request: Request, segments: readonly string[]): Promise<Response | undefined> {
      if (segments.join('/') === 'tool-model' && request.method === 'PUT') {
        return await writeToolModel(request);
      }
      return undefined;
    },
  };
}
