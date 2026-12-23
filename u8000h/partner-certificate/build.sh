#!/bin/bash
# Builds partner-certificate for a Mac with an Apple chip and packs it the way "Set up TV.command" expects it.
# The setup file checks the archive, so put the checksum from the last line into its PARTNER_ARCHIVE_SHA.
set -e
cd "$(dirname "$0")"
OUT=$(cd ../.. && pwd)/build/u8000h
ARCHIVE="$OUT/out/partner-certificate-1.0-macos-arm64.tar.gz"
PKCS12_COMMIT=3f3c46949e40fa60dbe7983c211f5f119b130b1c # v0.8.0
CRYPTO_COMMIT=4677eb4e1796b3a3545a40ac127becf367f1601f

get() { # name, commit, address
  [ -d "$OUT/deps/$1" ] && return
  git init -q "$OUT/deps/$1"
  git -C "$OUT/deps/$1" fetch -q --depth 1 "$3" "$2"
  git -C "$OUT/deps/$1" checkout -q FETCH_HEAD
}
mkdir -p "$OUT/deps" "$OUT/out"
get go-pkcs12 "$PKCS12_COMMIT" https://github.com/SSLMate/go-pkcs12
get crypto "$CRYPTO_COMMIT" https://github.com/golang/crypto
CGO_ENABLED=0 GOOS=darwin GOARCH=arm64 go build -trimpath -ldflags="-s -w" -o "$OUT/partner-certificate" .
tar -C "$OUT" --owner=0 --group=0 --mode=755 --mtime=2026-12-22 -czf "$ARCHIVE" partner-certificate
sha256sum "$ARCHIVE"
