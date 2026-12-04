import { join } from 'node:path';
import { capability } from '../../capabilities/execute-tool.ts';
import { definePlugin } from '../plugin.ts';
import { createWebFetchTool } from './web-fetch.ts';

export default definePlugin({
  id: 'web-fetch',
  // Read-only network access is part of the Playground's fixed capability set.
  hosts: ['telegram', 'playground', 'discord'],
  skills: [join(import.meta.dirname, 'skills', 'web-fetch')],
  capabilities: ({ audit, config, deadline, storeToolImage }) => [
    capability(
      createWebFetchTool({
        audit,
        invocationDeadline: deadline,
        allowProxySyntheticAddresses: config.web_fetch?.allow_proxy_synthetic_addresses === true,
        allowAllAddresses: config.web_fetch?.dangerously_allow_all_ip_addresses === true,
        acceptMarkdown: config.web_fetch?.accept_markdown !== false,
        ...(storeToolImage === undefined ? {} : { storeImage: storeToolImage }),
      }),
      false,
    ),
  ],
});
