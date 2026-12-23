#!/bin/bash
# Builds what goes onto the Mac: build/u8000h/out/AeroTizen-U8000H.wgt and "build/u8000h/out/Set up TV.command".
# The version comes from launcher/version.txt. launcher/config.xml has to say the same.
set -e
HERE=$(cd "$(dirname "$0")" && pwd)
REPO=$(dirname "$HERE")
OUT="$REPO/build/u8000h"
VERSION=$(cat "$REPO/launcher/version.txt")
PACKAGE="$OUT/out/AeroTizen-U8000H.wgt"
SETUP="$OUT/out/Set up TV.command"

grep -q "version=\"$VERSION\"" "$REPO/launcher/config.xml" || { echo "launcher/config.xml does not say $VERSION"; exit 1; }
"$HERE/build.sh"
mkdir -p "$OUT/out"
rm -f "$PACKAGE"
(cd "$OUT/package" && find . -exec touch -d "$(date '+%Y-%m-%d %H:%M:00')" {} + && zip -q -r -X "$PACKAGE" .)
SHA=$(sha256sum "$PACKAGE" | cut -c1-64)
sed "s/@VERSION@/$VERSION/; s/@PACKAGE_SHA@/$SHA/" "$HERE/mac/Set up TV.command.template" > "$SETUP"
chmod 755 "$SETUP"
grep -q "^VERSION=$VERSION$" "$SETUP"
grep -q "^PACKAGE_SHA=$SHA$" "$SETUP"
bash -n "$SETUP"
echo "$VERSION $SHA"
ls -la "$OUT/out"
