#!/usr/bin/env bash
set -euo pipefail
node --test netlify/tests/privateplay.test.mjs
# Pin the immutable upstream release. Update this deliberately when needed.
version=2026.12.12
base="https://github.com/yt-dlp/yt-dlp/releases/download/$version"
mkdir -p netlify/bin
tmp="$(mktemp -d)"
trap 'rm -rf "$tmp"' EXIT
curl -fsSL --retry 2 "$base/yt-dlp_linux" -o "$tmp/yt-dlp_linux"
curl -fsSL --retry 2 "$base/SHA2-256SUMS" -o "$tmp/SHA2-256SUMS"
(
  cd "$tmp"
  grep -E '^[[:xdigit:]]{64} [ *]yt-dlp_linux$' SHA2-256SUMS > checksum
  sha256sum -c checksum
)
install -m 0755 "$tmp/yt-dlp_linux" netlify/bin/yt-dlp_linux
netlify/bin/yt-dlp_linux --version
