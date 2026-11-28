#!/bin/bash
# Build the juno-ax Accessibility helper only when the Swift source is newer than the binary.
set -euo pipefail
DIR="$(cd "$(dirname "$0")" && pwd)"
SRC="$DIR/ax.swift"
OUT="$DIR/bin/juno-ax"
mkdir -p "$DIR/bin"
if [ -x "$OUT" ] && [ "$OUT" -nt "$SRC" ]; then
  echo "juno-ax: up to date"
  exit 0
fi
echo "juno-ax: compiling..."
swiftc -O "$SRC" -o "$OUT.tmp"
mv -f "$OUT.tmp" "$OUT"
echo "juno-ax: built $OUT"
