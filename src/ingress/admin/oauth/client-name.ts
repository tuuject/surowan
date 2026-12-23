const MAX_CLIENT_NAME_LENGTH = 200;

/**
 * The name an app gives itself, as the panel shows it. Bidi controls are
 * dropped: inside a sentence on the consent page they could reorder the words
 * around the name.
 */
export function readClientName(value: unknown, fallback: string): string {
  const name = typeof value === 'string' ? value.replace(/\p{Bidi_Control}/gu, '').trim() : '';
  return name.length > 0 ? name.slice(0, MAX_CLIENT_NAME_LENGTH) : fallback;
}
