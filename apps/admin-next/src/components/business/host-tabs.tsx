import { Tabs } from '@tuuject/koi-react/tabs';
import type { ReactElement } from 'react';
import { CHAT_HOSTS, type ChatHost, hostName, isChatHost } from '@/lib/host';

/**
 * The switch between the chat hosts a page can show one at a time. The labels
 * are the platforms' own names, so the control needs no translation.
 */
export function HostTabs({
  label,
  value,
  onChange,
}: {
  /** What the switch chooses, for assistive technology. */
  readonly label: string;
  readonly value: ChatHost;
  readonly onChange: (host: ChatHost) => void;
}): ReactElement {
  return (
    <Tabs
      label={label}
      value={value}
      onChange={(next) => {
        if (isChatHost(next)) {
          onChange(next);
        }
      }}
      items={CHAT_HOSTS.map((host) => ({ value: host, label: hostName(host) }))}
    />
  );
}
