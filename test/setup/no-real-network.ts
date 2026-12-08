// Tests drive Faux providers and fixture doubles (Telegram, Discord, MCP,
// HTTP). An outbound connection to a real host is a test that silently depends
// on the network, so it fails here with the address it tried. Loopback, Unix
// sockets, the documentation ranges (used as black holes) and reserved names
// stay open.
import net from 'node:net';

const LOOPBACK_NAMES = new Set(['localhost', '0.0.0.0', '::', '::1']);
const DOCUMENTATION_PREFIXES = ['192.0.2.', '198.51.100.', '203.0.113.', '2001:db8:'];
const RESERVED_SUFFIXES = ['.invalid', '.test', '.example', '.localhost'];

function isTestOnlyHost(raw: string): boolean {
  const host = raw.replace(/^\[|\]$/g, '').toLowerCase();
  return (
    LOOPBACK_NAMES.has(host) ||
    host.startsWith('127.') ||
    host.startsWith('::ffff:127.') ||
    DOCUMENTATION_PREFIXES.some((prefix) => host.startsWith(prefix)) ||
    host === 'invalid' ||
    RESERVED_SUFFIXES.some((suffix) => host.endsWith(suffix))
  );
}

interface ConnectTarget {
  readonly host?: unknown;
  readonly path?: unknown;
  readonly port?: unknown;
}

/** The host of a `socket.connect(...)` call; `undefined` for Unix sockets and default-host calls. */
function targetHost(args: readonly unknown[]): string | undefined {
  const first = Array.isArray(args[0]) ? args[0][0] : args[0];
  if (typeof first === 'object' && first !== null) {
    const target = first as ConnectTarget;
    return typeof target.path === 'string' || typeof target.host !== 'string' ? undefined : target.host;
  }
  if (typeof first === 'string' && !/^\d+$/.test(first)) {
    return undefined;
  }
  return typeof args[1] === 'string' ? args[1] : undefined;
}

const originalConnect = net.Socket.prototype.connect;

net.Socket.prototype.connect = function connect(this: net.Socket, ...args: unknown[]): net.Socket {
  const host = targetHost(args);
  if (host !== undefined && !isTestOnlyHost(host)) {
    const error = Object.assign(
      new Error(`test tried to open a real network connection to ${host}; use a Faux provider or fixture double`),
      { code: 'ENETUNREACH' },
    );
    process.nextTick(() => this.destroy(error));
    return this;
  }
  return (originalConnect as (...connectArgs: unknown[]) => net.Socket).apply(this, args);
} as typeof net.Socket.prototype.connect;
