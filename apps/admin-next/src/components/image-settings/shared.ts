import type { SecretDraft } from '@/components/secret-input/secret-field.tsx';
import type { ImageModelConfig } from '@/lib/api/images.ts';
import { secretValueOf } from '../../lib/secret-draft.ts';

/** Model row in the form: `key` is a stable React key, `description` is normalized to a string. */
export type EditableModel = ImageModelConfig & { key: string; description: string };

/** Credential row in the form: `key` is a stable React key, `draft` carries the key input. */
export type EditableCredential = {
  key: string;
  name: string;
  /** True when the configuration already stores this credential. */
  saved: boolean;
  draft: SecretDraft;
};

/** Strip the stable key and omit empty descriptions before persisting. */
export function toModelPayload(model: EditableModel): ImageModelConfig {
  const { key: _key, description, ...rest } = model;
  return description.trim() === '' ? rest : { ...rest, description };
}

/**
 * What the form holds, to compare with what it held when it was last saved. A disabled service saves nothing but the
 * switch. A row without its key is listed too: it cannot be saved yet, but leaving the page would lose its name.
 */
export function formContent(
  enabled: boolean,
  credentials: readonly EditableCredential[],
  models: readonly EditableModel[],
) {
  return enabled
    ? {
        enabled,
        credentials: credentials
          .map(({ saved, name, draft }) => ({ saved, name: name.trim(), key: secretValueOf(draft, name.trim()) }))
          // An added row nobody filled in holds nothing.
          .filter((entry) => entry.saved || entry.name !== '' || entry.key !== null),
        models: models.map(toModelPayload),
      }
    : { enabled };
}
