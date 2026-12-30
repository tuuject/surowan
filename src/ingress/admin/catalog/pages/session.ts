/**
 * The session page: the routes a panel session or no credential at all owns.
 *
 * Part of `pages/index.ts`, which assembles every page in reading order; the
 * group data lives here so no single module carries the whole table.
 */
import type { ManualPageDefinition } from './types.ts';

export const SESSION_PAGE: ManualPageDefinition = {
  id: 'session',
  groups: [
    {
      id: 'public',
      page: 'session',
      commands: ['session show', 'logout'],
      routes: [
        'POST /api/auth/login',
        'POST /api/auth/pairing',
        'POST /api/auth/passkeys/login/options',
        'POST /api/auth/passkeys/login/verify',
        'POST /api/pairing/claim',
      ],
      title: { zh: '无需凭据', en: 'Without a credential' },
      description: 'Routes that answer without a credential.',
    },
    {
      id: 'auth',
      page: 'session',
      commands: ['account update', 'passkey list', 'passkey delete', 'password delete'],
      routes: ['POST /api/auth/passkeys/register/options', 'POST /api/auth/passkeys/register/verify'],
      title: { zh: '账号与 Passkey', en: 'Account and passkeys' },
      description: 'The signed-in account and its passkeys.',
    },
    {
      id: 'api-keys',
      page: 'session',
      commands: ['api-key list', 'api-key create', 'api-key revoke'],
      routes: ['PUT /api/api-keys/:id', 'POST /api/api-keys/:id/rotate'],
      title: { zh: 'API key', en: 'API keys' },
      description: 'Programmatic API key management.',
    },
    {
      id: 'oauth',
      page: 'session',
      commands: [],
      routes: [
        'GET /api/oauth/pending',
        'POST /api/oauth/consent',
        'GET /api/oauth/grants',
        'DELETE /api/oauth/grants/:id',
      ],
      title: { zh: 'MCP OAuth', en: 'MCP OAuth' },
      description: 'MCP OAuth authorization requests and grants.',
    },
    {
      id: 'keychain',
      page: 'session',
      commands: [],
      routes: [
        'GET /api/keychain',
        'POST /api/keychain',
        'POST /api/keychain/purge',
        'PUT /api/keychain/:name',
        'DELETE /api/keychain/:name',
      ],
      title: { zh: 'Keychain', en: 'Keychain' },
      description: 'Keychain entries that hold secrets.',
    },
    {
      id: 'live',
      page: 'session',
      commands: [],
      routes: ['GET /api/live/invocations', 'GET /api/live/invocations/:id'],
      title: { zh: '实时流', en: 'Live streams' },
      description: 'Server-Sent Events streams for the live panel.',
    },
  ],
};
