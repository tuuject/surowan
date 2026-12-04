import { css } from '@tuuject/koi-react/styled-system/css';
import type { ReactElement, ReactNode } from 'react';
import { type HostChatRef, hostChatId, hostPrefix } from '@/lib/host';
import { TechText } from './bidi-text';

const prefixClass = css({ color: 'text-muted', unicodeBidi: 'isolate' });

/**
 * Every place the panel names a chat goes through this one label: the host in
 * square brackets, then the chat's title, or its id in mono when it has none.
 * `[Telegram] Product group`, `[Discord] general`, `[Playground] Room`. The host
 * comes from the row, never from a default, so a row from an unknown host is
 * tagged with its own name instead of passing for a Telegram chat.
 */
export function ChatLabel({
  chat,
  fallback,
}: {
  readonly chat: HostChatRef & { readonly title: string | null };
  /** Shown when the chat has neither a title nor an id. */
  readonly fallback?: ReactNode;
}): ReactElement {
  const id = hostChatId(chat);
  let name: ReactNode;
  if (chat.title !== null) {
    name = <bdi dir="auto">{chat.title}</bdi>;
  } else if (id !== null) {
    name = <TechText>{id}</TechText>;
  } else {
    name = fallback ?? null;
  }
  return (
    <span>
      <bdi dir="ltr" className={prefixClass}>
        {hostPrefix(chat.host_kind)}
      </bdi>
      {name === null ? null : <> {name}</>}
    </span>
  );
}
