#!/usr/bin/env bash
# Builds buddy-keys, the push-to-talk key helper (apps/desktop/native/buddy-keys.swift), as a universal binary
# into apps/desktop/vendor/keys/. Needs Xcode or the Command Line Tools (swiftc).
set -euo pipefail
cd "$(dirname "$0")/.."
mkdir -p vendor/keys
tmp="$(mktemp -d)"
trap 'rm -rf "$tmp"' EXIT
swiftc -O -target arm64-apple-macos13 native/buddy-keys.swift -o "$tmp/arm64"
swiftc -O -target x86_64-apple-macos13 native/buddy-keys.swift -o "$tmp/x86_64"
lipo -create "$tmp/arm64" "$tmp/x86_64" -output vendor/keys/buddy-keys
chmod +x vendor/keys/buddy-keys
echo "Built vendor/keys/buddy-keys"
