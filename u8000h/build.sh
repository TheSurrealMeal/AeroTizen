#!/bin/sh
# Builds the launcher and leaves the unpacked package in build/u8000h/package.
REPO=$(cd "$(dirname "$0")/.." && pwd)
OUT="$REPO/build/u8000h"
cd "$REPO" && npm run build || exit 1
rm -rf "$OUT/package" && mkdir -p "$OUT" && cp -r dist/launcher "$OUT/package"
# The component tests leave their timings in launcher/node_modules, which the build copies.
rm -rf "$OUT/package/node_modules"
echo "package: $OUT/package, version $(cat "$OUT/package/version.txt")"
