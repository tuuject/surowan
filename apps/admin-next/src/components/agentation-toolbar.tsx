import { Agentation } from 'agentation';
import type { ReactElement } from 'react';

/**
 * The Agentation annotation toolbar. `__root.tsx` imports this module lazily,
 * so the library is a chunk of its own that a browser fetches only while the
 * live `developer.agentation` switch is on for a signed-in administrator.
 *
 * Notes leave the browser only through the clipboard: no sync `endpoint` and
 * no `webhookUrl` are passed, and the panel CSP (`connect-src 'self'`) refuses
 * a webhook typed into the toolbar's own settings as well.
 */
export default function AgentationToolbar(): ReactElement {
  return <Agentation appName="Surowan Admin Panel" />;
}
