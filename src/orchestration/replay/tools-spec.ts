/**
 * Shared replay tool spec: the current-schema input guards, the replay-only
 * constants, and the projection of one registry definition onto an agent tool.
 *
 * Both replay tool modules use it without importing the registry itself; it
 * stays free of store and runtime wiring.
 */

import Type, { type TSchema } from 'typebox';
import Compile from 'typebox/compile';
import { EndInvocationInputSchema } from '../../capabilities/end-invocation-tool.ts';
import { SendInputSchema, SendReplyInputSchema } from '../../capabilities/send/index.ts';
import {
  AddMemoInputSchema,
  DeleteMemoInputSchema,
  ReadMemoryInputSchema,
  SaveMemoImageInputSchema,
  SearchMemoryInputSchema,
  UpdateMemoInputSchema,
} from '../../context/memo-pad/index.ts';
import { AlarmInputSchema, DeleteAlarmInputSchema, ListAlarmInputSchema } from '../../plugins/alarm/alarm.ts';
import {
  ImageGenerateInputSchema,
  ListImageModelsInputSchema,
  SearchImageAssetsInputSchema,
} from '../../plugins/image/image.ts';
import type { ReplayToolDefinition } from './tools.ts';

/** Current-schema guards: model-facing schemas come from the active tool registry. */
export const SendInputValidator = Compile(SendInputSchema);
export const SendReplyInputValidator = Compile(SendReplyInputSchema);
export const AddMemoInputValidator = Compile(AddMemoInputSchema);
export const UpdateMemoInputValidator = Compile(UpdateMemoInputSchema);
export const DeleteMemoInputValidator = Compile(DeleteMemoInputSchema);
export const SearchMemoryInputValidator = Compile(SearchMemoryInputSchema);
export const ReadMemoryInputValidator = Compile(ReadMemoryInputSchema);
export const SaveMemoImageInputValidator = Compile(SaveMemoImageInputSchema);
export const AlarmInputValidator = Compile(AlarmInputSchema);
export const ListAlarmInputValidator = Compile(ListAlarmInputSchema);
export const DeleteAlarmInputValidator = Compile(DeleteAlarmInputSchema);
export const ImageGenerateInputValidator = Compile(ImageGenerateInputSchema);
export const ListImageModelsInputValidator = Compile(ListImageModelsInputSchema);
export const SearchImageAssetsInputValidator = Compile(SearchImageAssetsInputSchema);
export const ZzzInputValidator = Compile(Type.Object({}, { additionalProperties: false }));
export const EndInvocationInputValidator = Compile(EndInvocationInputSchema);
/**
 * Mirrors the current ReadInputSchema, which is module-private in
 * `capabilities/read-tool.ts`; the real path check is `SystemResources.resolve`.
 */
export const ReplayReadInputValidator = Compile(
  Type.Object(
    {
      uri: Type.String({ minLength: 1, maxLength: 512 }),
      base: Type.Optional(Type.String({ minLength: 1, maxLength: 512 })),
    },
    { additionalProperties: false },
  ),
);

/** Mirrors store/sleep.ts; replay never writes the sleep state. */
export const REPLAY_MINIMUM_SLEEP_MS = 8 * 60 * 60 * 1_000;
export const REPLAY_IMAGE_MODEL_ID = 'replay';
export const REPLAY_IMAGE_DEFAULT_OUTPUT_COUNT = 1;

/** Capabilities that have a real in-memory implementation; everything else is blocked. */
export const SYNTHETIC_CAPABILITIES: ReadonlySet<string> = new Set([
  'add_memo',
  'update_memo',
  'delete_memo',
  'alarm',
  'list_alarm',
  'delete_alarm',
  'image_generate',
  'list_image_models',
  'search_image_assets',
  'search_prompt_assets',
  'typing',
]);

/** The current registry supplies name, label, description, and parameters. */
export function replayToolBase(definition: ReplayToolDefinition): {
  name: string;
  label: string;
  description: string;
  parameters: TSchema;
} {
  return {
    name: definition.name,
    label: definition.label,
    description: definition.description,
    parameters: definition.parameters,
  };
}
