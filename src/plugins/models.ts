import type { Api, AssistantMessage, Model } from '@earendil-works/pi-ai';
import { errorStream } from '../platform/models/error-stream.ts';
import { listActiveTextModels } from '../platform/models/switch.ts';
import type { RuntimeConfigurationStore } from '../platform/runtime-config.ts';
import type { SecretStore } from '../platform/secrets.ts';
import { type AuxiliaryModelCall, openAuxiliaryModelCall } from '../store/model-calls.ts';
import type { Orm } from '../store/store.ts';
import type { PluginModels } from './service.ts';

/**
 * The provider registry as a plugin service sees it. Every call goes through
 * the one registry the agent uses and is audited and billed like the other
 * calls the runtime makes outside an agent loop; a reload applies to the next
 * call because the snapshot is taken per call.
 */
export function createPluginModels(options: {
  readonly orm: Orm;
  readonly configStore: RuntimeConfigurationStore;
  readonly secrets: SecretStore;
}): PluginModels {
  const { orm, configStore, secrets } = options;
  const registered = (provider: string, model: string): Model<Api> | undefined =>
    configStore.current().models.getModel(provider, model);
  return {
    list: () => listActiveTextModels(configStore),
    get: (provider, model) => {
      const found = registered(provider, model);
      return found === undefined ? undefined : withoutConnection(found);
    },
    stream: (requested, context, streamOptions) => {
      const { models } = configStore.current();
      const model = models.getModel(requested.provider, requested.id);
      if (model === undefined) {
        return errorStream(requested, `Model ${requested.provider}/${requested.id} is not configured`);
      }
      const call = openAuxiliaryModelCall(orm, { provider: model.provider, model: model.id });
      const fail = (error: unknown): string => {
        const errorDetail = secrets.redactError(error);
        call.finish({ state: 'error', errorCode: 'plugin_model_error', errorDetail });
        return errorDetail;
      };
      try {
        const stream = models.streamSimple(model, context, streamOptions);
        void stream
          .result()
          .then((message) => settle(call, message, secrets), fail)
          // The store may already be closed when a stream outlives the shutdown.
          .catch(() => undefined);
        return stream;
      } catch (error) {
        return errorStream(requested, fail(error));
      }
    },
  };
}

function settle(call: AuxiliaryModelCall, message: AssistantMessage, secrets: SecretStore): void {
  const failed = message.stopReason === 'error' || message.stopReason === 'aborted';
  call.finish({
    state: failed ? 'error' : 'success',
    errorCode: failed ? `plugin_model_${message.stopReason}` : null,
    errorDetail: message.errorMessage === undefined ? null : secrets.redact(message.errorMessage),
    usage: message.usage,
  });
}

/** Custom headers can carry resolved credentials, and an address may carry a token. */
function withoutConnection(model: Model<Api>): Model<Api> {
  const { headers: _headers, ...rest } = model;
  return { ...rest, baseUrl: '' };
}
