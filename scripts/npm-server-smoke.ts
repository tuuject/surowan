/**
 * End-to-end smoke test for the published `@tuuject/surowan` npm package.
 *
 * Packs the server package, installs the tarball into an isolated global
 * prefix, and exercises the installed `surowan` binary: check-config, bundled
 * assets, the standalone Lottie renderer, `serve` with the Admin Panel, SQLite
 * migrations, and `doctor`. POSIX-only.
 *
 * Usage:
 *   node scripts/npm-server-smoke.ts
 */
import { main } from './npm-server-smoke/main.ts';

await main();
