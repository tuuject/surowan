import { writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { parseVersion, resolveVersion } from '../../../src/platform/version.ts';

const repositoryRoot = resolve(import.meta.dirname, '../../..');
const requested = process.env.SUROWAN_VERSION;
const version = requested === undefined ? resolveVersion(repositoryRoot) : parseVersion(requested);
if (version === undefined) {
  throw new Error(`Invalid SUROWAN_VERSION: ${requested}`);
}

// Match the Docker build's version file exactly; the runtime parser is shared,
// so an explicitly supplied version cannot drift to an incompatible channel.
await writeFile(
  resolve(import.meta.dirname, '../dist/version'),
  `Version: ${version.version}\nChannel: ${version.channel}\n`,
);
console.log(`Packed ${version.version} (${version.channel})`);
