#!/usr/bin/env bash
#
# Builds and packages `surowan-client` for every published target.
#
#   build-release.sh <version> <output-directory>
#
# The version is the release tag without its prefix (`0.1.0` for
# `surowan-client-v0.1.0`) and is injected into the binary, because a released
# binary has to be able to answer `version` with the release it came from.
#
# Every target is a static binary (`CGO_ENABLED=0`) built with `-trimpath`, so a
# build carries no local paths and needs no C toolchain on the target.
#
# The output directory is created when it does not exist and reused when it
# does, so a re-run refreshes the artifacts instead of nesting a second copy.
#
# Archive names are `surowan-client_<version>_<os>_<arch>`. The two mips64
# targets are the exception: Go names them `mips64` (big-endian) and `mips64le`
# (little-endian), and the bare name does not say which endianness it is, so the
# archives are named `_be` and `_le`.
set -euo pipefail

if [ "$#" -ne 2 ]; then
  echo "usage: $0 <version> <output-directory>" >&2
  exit 2
fi

VERSION="$1"
# Two statements, not one `cd ... && pwd || mkdir ... && cd ...`: an `&&`/`||`
# chain binds left to right, and with an existing directory it produced a
# two-line value instead of a path.
mkdir -p "$2"
OUT="$(cd "$2" && pwd)"
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
LICENSE="$(cd "$ROOT/.." && pwd)/LICENSE"
LDFLAGS="-s -w -X github.com/tuuject/surowan/client/internal/version.Value=${VERSION}"

cd "$ROOT"

# One target: build, then pack as zip on Windows and tar.gz everywhere else.
# `3` is the archive's architecture name, which is not always GOARCH.
build() {
  local goos="$1" goarch="$2" arch="$3" env="${4:-}"
  local name="surowan-client_${VERSION}_${goos}_${arch}"
  local stage; stage="$(mktemp -d)"
  local binary="surowan-client"
  if [ "$goos" = "windows" ]; then
    binary="surowan-client.exe"
  fi

  echo "building ${goos}/${goarch} -> ${name}"
  # shellcheck disable=SC2086
  env CGO_ENABLED=0 GOOS="$goos" GOARCH="$goarch" ${env} \
    go build -trimpath -ldflags "$LDFLAGS" -o "$stage/$binary" ./cmd/surowan-client

  cp "$LICENSE" "$stage/LICENSE"
  if [ "$goos" = "windows" ]; then
    (cd "$stage" && zip -q -X "$OUT/$name.zip" "$binary" LICENSE)
  else
    tar -C "$stage" -czf "$OUT/$name.tar.gz" "$binary" LICENSE
  fi
  rm -rf "$stage"
}

build windows amd64 amd64
build windows arm64 arm64
build darwin arm64 arm64
build linux amd64 amd64
build linux arm64 arm64
build linux arm arm "GOARM=7"
# Big-endian, then little-endian: the same architecture family, two byte orders.
# Both are built for a soft-float ABI. The default is hard-float, and plenty of
# mips64 devices in the field (Octeon routers, for one) have no FPU; a soft-float
# binary runs on a machine that does, and this client has no floating-point hot
# path to pay for it.
build linux mips64 mips64be "GOMIPS64=softfloat"
build linux mips64le mips64le "GOMIPS64=softfloat"

# One checksum file for every archive, so a download can be verified without the
# API. It excludes itself.
(cd "$OUT" && ls -1 ./*.tar.gz ./*.zip | sort | xargs sha256sum > SHA256SUMS)

echo "packed into $OUT"
ls -l "$OUT"
