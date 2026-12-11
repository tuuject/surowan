# Server package maintenance

The publishable package is `@tuuject/surowan`; the repository root remains the private source workspace. Publishing and `.github/workflows/npm.yml` integration are intentionally not wired yet: a maintainer must first configure npm trusted publishing for this package.

## Build and inspect

From the repository root, with dependencies installed:

```bash
pnpm run server:build
pnpm --filter @tuuject/surowan pack --pack-destination "$PWD/dist/npm"
```

`prepack` runs the same build, including the Admin Panel, bundled English manual and private workspace package builds. Rolldown preserves the repository-relative module layout under `dist/`; `scripts/copy-assets.ts` copies only explicitly allowlisted Git-tracked source assets plus the generated manual and panel, then copies the root Apache-2.0 LICENSE. Registry dependencies stay external, including native modules, while `@surowan/admin-surface` and `@surowan/image-service` are bundled.

The build writes `dist/version` in the Docker image's format. By default it uses the source checkout's own tag/Git/fallback resolution. For a release build, set the exact runtime version explicitly; the build rejects values the runtime parser does not accept:

```bash
SUROWAN_VERSION=1.2.3 pnpm run server:build
```

When changing the package's npm `version` for a release, set `SUROWAN_VERSION` to the same release version before packing. A local package build may intentionally retain a Develop runtime version.

## Docker image

The root `Dockerfile` ships this package build, not the TypeScript sources. Its first stage runs `pnpm --filter @tuuject/surowan run build` on the build host, and the second stage runs `pnpm deploy --prod --offline` for the target platform, which installs the published files with production dependencies at the versions the shared lockfile pins. The runtime copies the deployed directory to `/app`. Its entrypoint runs `node /app/dist/src/cli.js`, and `/app/src/cli.ts` remains as a one-line forward for the documented `docker compose exec … node /app/src/cli.ts` commands. A change to the package build therefore changes both distributions. The deploy stage loads every native binding on each target platform, so a missing prebuild fails the multi-arch build. On pull requests, the image-smoke job builds the image with a fixed release version and checks its contents and runtime version. It also runs `doctor` and `serve` through the entrypoint, and the documented `exec` form against the live container.

The Docker build context has no `.git`. The image build sets `SUROWAN_ASSET_SOURCE=build-context`, so `scripts/copy-assets.ts` reads its allowlisted asset roots from the directory tree that `.dockerignore` has already filtered. It skips the Git-only check that `apps/admin-next/public` contains no untracked files. Every other build, including `pnpm pack`, keeps the default `git` mode.

## Smoke test

```bash
pnpm run server:smoke
```

The script packs a fresh tarball with an explicit release version, validates its manifest and LICENSE, then installs it under a temporary `npm install -g --prefix`. It exercises usage, offline `check-config`, the standalone Lottie renderer, local `doctor` probes and a temporary Admin Panel/server; it also checks referenced JavaScript assets and every applied SQLite migration. It never installs into the machine's real global prefix and removes its temporary directories. The runner is POSIX-only because it uses detached process groups and POSIX signals for hard command deadlines and server shutdown; run it on Linux or macOS, not Windows. npm installation needs registry access; the minimal runtime configuration has no model, Telegram, Discord or MCP credentials, so `doctor` does not perform those network probes. FFmpeg and FFprobe must be installed on the host for the complete doctor run. If they are absent, the smoke test explicitly accepts doctor's expected `ENOENT` after its SQLite/sharp probes and separately validates the Lottie renderer, installed manual, system skills and MCP skill catalog.

Unimported child-process or worker entries belong in the commented `standaloneEntries` list in `rolldown.config.ts`; this preserves their source-relative location for `import.meta.dirname`-based spawning.
