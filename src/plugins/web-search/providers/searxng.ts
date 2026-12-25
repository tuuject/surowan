import { contribute, definePlugin } from '../../plugin.ts';
import { type SearchProviderSpec, WEB_SEARCH_PROVIDERS } from '../extension.ts';
import { mapHits, resultList } from './shared.ts';

/**
 * SearXNG is self-hosted: the endpoint is required and carries no credential.
 * Only the JSON output is usable, so the request asks for it explicitly; a 403
 * usually means the instance disabled that format, which the core reports.
 */
export const searxng: SearchProviderSpec = {
  rule: {
    id: 'searxng',
    label: 'SearXNG',
    // Self-hosted instances have no shared address and need no credential.
    keyPolicy: 'forbidden',
    queryLimit: 500,
    supportsResultCount: false,
  },
  build: ({ query, endpoint }) => {
    const url = new URL(endpoint);
    if (!url.pathname.replace(/\/+$/, '').endsWith('/search')) {
      url.pathname = `${url.pathname.replace(/\/+$/, '')}/search`;
    }
    url.searchParams.set('q', query);
    url.searchParams.set('format', 'json');
    return {
      url: url.href,
      method: 'GET',
      headers: { accept: 'application/json', 'accept-encoding': 'identity' },
    };
  },
  parse: (payload) => mapHits(resultList(payload, ['results']), ['content', 'snippet', 'description']),
};

export default definePlugin({
  id: 'web-search-searxng',
  hosts: ['telegram', 'playground', 'discord'],
  dependencies: ['web-search'],
  extensions: [contribute(WEB_SEARCH_PROVIDERS, searxng)],
});
