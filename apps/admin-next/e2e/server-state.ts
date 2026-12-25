/**
 * Process-wide mutable state of the E2E backend process.
 *
 * The concerns of `e2e/server.ts` live in sibling modules (relay fixture, rooms,
 * hooks, config, fixtures, lifecycle); they all reach the few handles boot
 * publishes here instead of importing each other's globals, which keeps the
 * module graph acyclic and the boot order in one readable place.
 */
import type { ServerType } from '@hono/node-server';
import type { SqliteStore } from '../../../src/adapters/local-monolith/database.ts';
import type { McpManager } from '../../../src/capabilities/mcp/index.ts';
import type { AdminServer } from '../../../src/ingress/admin/index.ts';
import type { ImConnectionRegistry } from '../../../src/platform/im-connection.ts';
import type { LoadedPlugins } from '../../../src/plugins/plugin.ts';

export const state: {
  store: SqliteStore | null;
  /** The listener serving the API, the SPA and `/__e2e/**`. */
  server: ServerType | null;
  /** The loopback upstream the config's providers point at. */
  upstream: ServerType | null;
  admin: AdminServer | null;
  /** Live IM state handed to `AdminServer`; hooks move it between statuses. */
  connections: ImConnectionRegistry | null;
  /** The outbound MCP manager; stopped before the store closes on shutdown. */
  mcpManager: McpManager | null;
  /** The plugins whose services run, only for the docs suite; their workers stop on shutdown. */
  plugins: LoadedPlugins | null;
  /** Temp directory holding the config, key jar and SQLite file; removed on shutdown. */
  directory: string;
  shuttingDown: boolean;
  /** Set by the hook that makes the next config apply fail. */
  failNextConfigApply: boolean;
} = {
  store: null,
  server: null,
  upstream: null,
  admin: null,
  connections: null,
  mcpManager: null,
  plugins: null,
  directory: '',
  shuttingDown: false,
  failNextConfigApply: false,
};
