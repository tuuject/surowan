import { Avatar } from '@tuuject/koi-react/avatar';
import { css } from '@tuuject/koi-react/styled-system/css';
import type { ReactElement } from 'react';

/**
 * Categorical avatar fills. Scale steps are illustration only: each pair is a
 * fixed light/dark-safe combination, so a name has the same colour in both
 * themes and no role token is repurposed as a person's colour.
 */
const TONES = [
  css({ bg: 'primary.200', color: 'primary.900' }),
  css({ bg: 'accent.200', color: 'accent.900' }),
  css({ bg: 'secondary.200', color: 'secondary.900' }),
  css({ bg: 'warning.200', color: 'warning.900' }),
  css({ bg: 'error.200', color: 'error.900' }),
  css({ bg: 'primary.300', color: 'primary.950' }),
  css({ bg: 'accent.300', color: 'accent.950' }),
  css({ bg: 'secondary.300', color: 'secondary.950' }),
] as const;

/** The room's own identity wears the action colour; a person's tone follows their id. */
const BOT = css({ bg: 'action', color: 'on-action' });

function toneFor(id: string): string {
  let hash = 0;
  for (const character of id) {
    hash = (hash * 31 + (character.codePointAt(0) ?? 0)) >>> 0;
  }
  return TONES[hash % TONES.length] ?? TONES[0];
}

export function MemberAvatar({
  id,
  name,
  isBot,
  size = 'sm',
  decorative = true,
}: {
  readonly id: string;
  readonly name: string;
  readonly isBot: boolean;
  readonly size?: 'sm' | 'md' | 'lg' | 'xl';
  /** Hide the redundant initials/name when the row already shows the name next to it. */
  readonly decorative?: boolean;
}): ReactElement {
  return (
    <Avatar
      name={name}
      size={size}
      aria-hidden={decorative ? 'true' : undefined}
      className={isBot ? BOT : toneFor(id)}
    />
  );
}
