# Server package maintenance

The publishable package is `@tuuject/surowan`; the repository root remains the private source workspace.

## Publishing

The `build-server` and `publish-server` jobs in `.github/workflows/npm.yml` stage this package. They use the same triggers, npm versions, dist-tags and approval flow as the CLI job described in [`packages/cli/RELEASING.md`](../cli/RELEASING.md), and run independently of it, so one package failing never blocks the other. Each package's staging job has its own concurrency queue.

- A `main` push stages `0.0.0-canary.<run_number>.<run_attempt>.g<12-hex SHA>` under the `canary` dist-tag. Its runtime version is `v0.0.0-develop-<same 12 hex>`: the Admin Panel and outbound `User-Agent` report a Develop build of that commit, not a release.
- A strict `vMAJOR.MINOR.PATCH` tag stages that version under `latest`, with the runtime version `vMAJOR.MINOR.PATCH` on the Release channel. `CHANGELOG.md` must already have a section for it, or `build-server` stops before packing.
- `scripts/npm-release.ts` chooses both versions. `build-server` writes the npm version into the disposable checkout's `packages/server/package.json` and packs once with `SUROWAN_VERSION` set to the runtime version. It checks the packed manifest version, records the tarball's SHA-256 and uploads it as an artifact. Then it runs `pnpm run server:smoke` against that tarball (`SUROWAN_SMOKE_TARBALL`); the smoke also asserts the installed runtime version.
- `build-server` has no OIDC token: its install, build and smoke run repository and dependency code, including the lifecycle scripts of the smoke's `npm install`. Only `publish-server` holds `id-token: write`. It runs no repository code: it downloads the artifact, checks the recorded digest, then stages that file after a dry-run.
- The job only stages. List pending versions with `npm stage list @tuuject/surowan`, then `npm stage approve <stage-id>` (2FA) or `npm stage reject <stage-id>`. A canary that is never approved never reaches the `canary` dist-tag.

The `version` field in the source tree's `packages/server/package.json` is not a release source; the tag is.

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

The script packs a fresh tarball with an explicit release version, validates its manifest and LICENSE, then installs it under a temporary `npm install -g --prefix`. It exercises usage, offline `check-config`, the standalone Lottie renderer, local `doctor` probes and a temporary Admin Panel/server; it also checks referenced JavaScript assets and every applied SQLite migration. To smoke-test an existing tarball instead, set `SUROWAN_SMOKE_TARBALL` to its path and `SUROWAN_VERSION` to the runtime version it was packed with; the publish job does this. It never installs into the machine's real global prefix and removes its temporary directories. The runner is POSIX-only because it uses detached process groups and POSIX signals for hard command deadlines and server shutdown; run it on Linux or macOS, not Windows. npm installation needs registry access; the minimal runtime configuration has no model, Telegram, Discord or MCP credentials, so `doctor` does not perform those network probes. FFmpeg and FFprobe must be installed on the host for the complete doctor run. If they are absent, the smoke test explicitly accepts doctor's expected `ENOENT` after its SQLite/sharp probes and separately validates the Lottie renderer, installed manual, system skills and MCP skill catalog.

Unimported child-process or worker entries belong in the commented `standaloneEntries` list in `rolldown.config.ts`; this preserves their source-relative location for `import.meta.dirname`-based spawning.

## First release and trusted publisher

npm can only attach a trusted publisher to an existing package, so the first version was published by hand: `0.0.2`, on 2026-12-14, from commit `7a9a2b09`. The steps were the CLI runbook's first-release bootstrap applied to this package: set the package version to `0.0.2` in a disposable worktree, pack with `SUROWAN_VERSION=0.0.2`, inspect the tarball with a dry-run, then `npm publish` that same tarball. npm first served a `0.0.0-stage` placeholder (`stub: true`) and switched `latest` to `0.0.2` after a few minutes; the placeholder stays in the version list. npm never accepts a published version again, so the first tag-driven stable release must be later than `0.0.2`.

Configure the trusted publisher like the CLI's: GitHub Actions, organization `tuuject`, repository `surowan`, workflow filename `npm.yml`, no environment, and stage publish only (leave **Allow npm publish** off). A saved configuration cannot be edited; fix a mistake by deleting and recreating it. Once a real canary and a stable release have been staged and approved, select **Require two-factor authentication and disallow tokens** under Publishing access; trusted publishing keeps working.
