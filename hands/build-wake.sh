#!/bin/bash
# Build the wake-word helper only when the Swift source is newer than the binary.
set -euo pipefail
DIR="$(cd "$(dirname "$0")" && pwd)"
SRC="$DIR/wake.swift"
OUT="$DIR/bin/juno-wake"
PLIST="$DIR/bin/juno-wake-info.plist"
mkdir -p "$DIR/bin"
if [ -x "$OUT" ] && [ "$OUT" -nt "$SRC" ] && [ "$OUT" -nt "$0" ]; then
  echo "juno-wake: up to date"
  exit 0
fi

# TCC needs usage strings even for a CLI. They are embedded in the Mach-O;
# macOS still attributes the prompt to the responsible parent app.
cat > "$PLIST" <<'EOF'
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>CFBundleIdentifier</key>
  <string>com.juno.wake</string>
  <key>CFBundleName</key>
  <string>Juno Wake</string>
  <key>NSSpeechRecognitionUsageDescription</key>
  <string>Juno listens for the Hey Juno wake phrase so it can start hands-free.</string>
  <key>NSMicrophoneUsageDescription</key>
  <string>Juno listens for the Hey Juno wake phrase so it can start hands-free.</string>
</dict>
</plist>
EOF

echo "juno-wake: compiling..."
swiftc -O -swift-version 5 "$SRC" -o "$OUT.tmp" \
  -Xlinker -sectcreate -Xlinker __TEXT -Xlinker __info_plist -Xlinker "$PLIST"
codesign --sign - --force "$OUT.tmp" >/dev/null 2>&1 || true
mv -f "$OUT.tmp" "$OUT"
echo "juno-wake: built $OUT"
