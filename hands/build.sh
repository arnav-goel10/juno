#!/bin/bash
# Build the hands helper only when the Swift source is newer than the binary.
set -euo pipefail
DIR="$(cd "$(dirname "$0")" && pwd)"
SRC="$DIR/hands.swift"
OUT="$DIR/bin/hands"
mkdir -p "$DIR/bin"
if [ -x "$OUT" ] && [ "$OUT" -nt "$SRC" ]; then
  echo "hands: up to date"
  exit 0
fi
echo "hands: compiling..."
swiftc -O "$SRC" -o "$OUT.tmp"
mv -f "$OUT.tmp" "$OUT"
echo "hands: built $OUT"
