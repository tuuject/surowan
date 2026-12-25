import { contribute, definePlugin } from '../../plugin.ts';
import { type SearchProviderSpec, WEB_SEARCH_PROVIDERS } from '../extension.ts';
import { mapHits, resultList } from './shared.ts';

/**
 * Brave's web endpoint is a GET with the subscription token in a header and
 * `{ web: { results: [{ title, url, description }] } }` in the body.
 */
export const brave: SearchProviderSpec = {
  rule: {
    id: 'brave',
    label: 'Brave Search',
    defaultEndpoint: 'https://api.search.brave.com/res/v1/web/search',
    keyPolicy: 'required',
    queryLimit: 400,
    supportsResultCount: true,
  },
  build: ({ query, count, endpoint, key }) => {
    const url = new URL(endpoint);
    url.searchParams.set('q', query);
    url.searchParams.set('count', String(count));
    return {
      url: url.href,
      method: 'GET',
      headers: {
        accept: 'application/json',
        'accept-encoding': 'identity',
        'x-subscription-token': key ?? '',
      },
    };
  },
  // Brave omits `web` entirely when nothing matched; the `type: "search"`
  // envelope is what still identifies a well-formed empty answer.
  parse: (payload) =>
    mapHits(
      resultList(payload, ['web.results', 'results'], (record) => record.type === 'search'),
      ['description', 'snippet'],
    ),
};

export default definePlugin({
  id: 'web-search-brave',
  hosts: ['telegram', 'playground', 'discord'],
  dependencies: ['web-search'],
  extensions: [contribute(WEB_SEARCH_PROVIDERS, brave)],
});
