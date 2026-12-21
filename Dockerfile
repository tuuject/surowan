# The image ships the same build as `npm install -g @tuuject/surowan`: the
# @tuuject/surowan package build (packages/server) is the single definition of
# what runs. Stage 1 runs that build, stage 2 deploys the package with its
# production dependencies for the target platform, and the runtime copies the
# deployed package as is.

# ── Stage 1: The npm package build ──────────────────────────────
# Its output is plain JS, Markdown and static assets, so this stage runs on the
# build host's own platform even for a cross-platform image. Under QEMU the
# arm64 admin build alone took ten times as long as on amd64.
FROM --platform=$BUILDPLATFORM node:24-bookworm-slim AS assets

WORKDIR /app

# better-sqlite3 ships prebuilt binaries for Node LTS; keep a toolchain for
# platforms where prebuild-install falls back to a source build.
RUN apt-get update && apt-get install -y --no-install-recommends python3 make g++ \
    && rm -rf /var/lib/apt/lists/*

# pnpm is the package manager; Node.js 24 is the runtime. Take the version from
# package.json's packageManager field so the image cannot drift from CI, and
# drop any "+sha512-..." suffix packageManager may carry.
COPY package.json ./
RUN PNPM_VERSION="$(node -p 'require("./package.json").packageManager.split("+")[0]')" \
    && npm install --global "$PNPM_VERSION"

# Cache layer: install deps before copying source
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
# The shared lockfile validates patch hashes even when the docs workspace is absent.
COPY patches ./patches
COPY apps/admin-next/package.json ./apps/admin-next/
# The server package's own devDependencies hold its bundler.
COPY packages/server/package.json ./packages/server/
# The root postinstall runs these scripts; without a .git they skip git hooks and agent skills.
COPY scripts/git-hooks.ts scripts/skills-postinstall.ts ./scripts/
RUN pnpm install --frozen-lockfile

COPY . .
# The package's prebuild compiles the private workspace packages, the Admin
# Panel and both bundled manuals (content/en/docs and content/zh/docs plus the
# examples enter the build context, see .dockerignore); build bundles src with
# rolldown, copies the runtime assets and writes dist/version.
# A cached install layer looks stale next to freshly checked-out manifests, so
# pnpm's pre-run reinstall, which fails on the docs-only patch, is disabled for
# the nested pnpm calls too. The build context has no .git, so the asset copy
# reads its allowlisted roots from the tree, which .dockerignore has filtered.
RUN PNPM_CONFIG_VERIFY_DEPS_BEFORE_RUN=false SUROWAN_ASSET_SOURCE=build-context \
    pnpm --filter @tuuject/surowan run build

# The release workflow passes the image's version as a build arg. It is declared
# after the build so a new version reuses the cached build above. The shared
# version script derives the channel with the runtime's own parser and fails the
# build on a version it cannot parse instead of silently falling back to
# Develop. Without the arg, dist/version keeps what the build resolved: the
# context has no .git, so that is the fixed Develop version.
ARG SUROWAN_VERSION
RUN if [ -n "$SUROWAN_VERSION" ]; then node packages/server/scripts/write-version.ts; fi

# ── Stage 2: Target-platform deployment ─────────────────────────
# pnpm deploy places the files the package publishes (package.json, dist/,
# LICENSE, README.md) next to an isolated node_modules holding its production
# dependencies for the target platform, native prebuilds included, at the
# versions the shared lockfile pins.
FROM node:24-bookworm-slim AS builder

WORKDIR /app

# pnpm for the fetch and deploy below; same packageManager lookup as the
# assets stage. No toolchain: nothing compiles native code here.
COPY package.json ./
RUN PNPM_VERSION="$(node -p 'require("./package.json").packageManager.split("+")[0]')" \
    && npm install --global "$PNPM_VERSION"

# Prefetch production deps into the pnpm store: this layer's inputs are the
# root package.json copied above, the lockfile, the workspace config and the
# patches, so a source change that leaves those alone reuses it.
COPY pnpm-lock.yaml pnpm-workspace.yaml ./
COPY patches ./patches
RUN pnpm fetch --prod

COPY packages/server/package.json packages/server/README.md ./packages/server/
COPY --from=assets /app/packages/server/dist ./packages/server/dist
COPY --from=assets /app/packages/server/LICENSE ./packages/server/LICENSE

# --offline: every package comes from the store prefetched above, so a missing
# one is a build error instead of a download. --trust-lockfile: deploy derives
# its own lockfile from the shared one and would re-check it against the
# supply-chain policies, which needs registry metadata the offline store lacks;
# the image trusts the committed lockfile, as the frozen install did before.
# --ignore-scripts: native modules ship prebuilds (better-sqlite3's build is
# denied in pnpm-workspace.yaml). The deploy's own lockfile and workspace config
# are install inputs, not runtime files.
RUN pnpm --filter @tuuject/surowan --prod deploy --offline --trust-lockfile --ignore-scripts /srv/surowan \
    && rm /srv/surowan/pnpm-lock.yaml /srv/surowan/pnpm-workspace.yaml

# This stage runs on the target platform (under QEMU for a foreign one), so
# loading every native binding here fails the build for an architecture whose
# prebuild did not install, before any image is pushed.
RUN cd /srv/surowan && node --input-type=module -e " \
      import { createRequire } from 'node:module'; \
      const require = createRequire('/srv/surowan/package.json'); \
      const Database = require('better-sqlite3'); \
      new Database(':memory:').prepare('SELECT 1').get(); \
      await require('sharp')({ create: { width: 1, height: 1, channels: 3, background: '#000' } }).png().toBuffer(); \
      require('@napi-rs/canvas').createCanvas(1, 1); \
      await require('@node-rs/argon2').hash('probe');"

# ── Stage 3: Runtime (Node.js 24) ───────────────────────────────
FROM node:24-bookworm-slim

# Runtime system dependencies:
#   ffmpeg / ffprobe — video sticker representative frame extraction
#   python3          — runtime offered to stdio MCP servers
#   gosu             — privilege drop in entrypoint
RUN apt-get update && apt-get install -y --no-install-recommends \
      ffmpeg \
      gosu \
      python3 \
    && rm -rf /var/lib/apt/lists/*

# Non-root user
RUN groupadd --system surowan \
    && useradd --system --gid surowan --home-dir /app --shell /usr/sbin/nologin surowan

WORKDIR /app

# The deployed package: package.json, dist/ (the compiled server plus the Admin
# Panel, manual, runtime assets and version file) and its node_modules.
COPY --from=builder --chown=surowan:surowan /srv/surowan ./

# `node /app/src/cli.ts` is the documented in-container command (docs, the
# Admin Panel login hint, agent skills, operators' scripts). It stays valid as
# a one-line forward to the compiled entry; no other source ships.
RUN mkdir /app/src \
    && printf '%s\n' "import '../dist/src/cli.js';" > /app/src/cli.ts \
    && chown -R surowan:surowan /app/src

# Entrypoint
COPY docker-entrypoint.sh /usr/local/bin/docker-entrypoint.sh
RUN chmod +x /usr/local/bin/docker-entrypoint.sh

# Data and config volume mount points
RUN mkdir -p /data /config && chown surowan:surowan /data /config

# npx-based stdio MCP servers run with an SDK-sanitized environment (HOME,
# PATH and a few other safe vars only), so the npm cache location must come
# from npm's global config instead of the environment. /data is a writable
# volume the entrypoint chowns to the runtime user on every boot.
RUN npm config set --global cache /data/.npm-cache

# Marks the official image. The Admin Panel login page then shows the exact
# `docker compose exec -u surowan plasticwan node /app/src/cli.ts pairing create
# --config /config/config.jsonc --web` command, whose user, paths and service
# name are this image's and the shipped docker-compose.yml's. A self-built image
# does not set it and gets only the generic hint: we do not guess its layout.
ENV SUROWAN_OFFICIAL_IMAGE=1

# PLASTICWAN_SUPERVISED is deliberately NOT set here: the image cannot know
# whether it will be run with a restart policy, and declaring supervision
# without one would offer a "restart now" button that stops the bot for good.
# The deployment sets it — see docker-compose.yml, next to `restart:`.

ENTRYPOINT ["docker-entrypoint.sh"]
CMD ["serve", "--config", "/config/config.jsonc"]
