#!/bin/bash
# Juno pre-flight: triggers every macOS permission prompt once and checks each moving part.
# Run it from Terminal before going on stage, and click Allow on anything that pops up.
cd "$(dirname "$0")/.." || exit 1
ok() { printf '  \033[32m✓\033[0m %s\n' "$1"; }
bad() { printf '  \033[31m✗\033[0m %s\n' "$1"; FAIL=1; }
FAIL=0

echo "Juno pre-flight"

echo "· Key"
if [ -n "$OPENAI_API_KEY" ] || grep -q '^OPENAI_API_KEY=' ~/.juno/.env 2>/dev/null || grep -q '^OPENAI_API_KEY=' .env 2>/dev/null; then ok "OpenAI key found"; else bad "No OPENAI_API_KEY (put it in ~/.juno/.env)"; fi

echo "· Network"
code=$(curl -s -o /dev/null -m 6 -w '%{http_code}' https://api.openai.com/v1/models)
if [ "$code" = "401" ] || [ "$code" = "200" ]; then ok "api.openai.com reachable"; else bad "Can't reach api.openai.com (got '$code'). Switch to hotspot."; fi

echo "· Helpers"
bash hands/build.sh >/dev/null 2>&1 && ok "hands built ($(hands/bin/hands screen))" || bad "hands failed to build"
[ -f hands/build-ax.sh ] && { bash hands/build-ax.sh >/dev/null 2>&1 && ok "juno-ax built" || bad "juno-ax failed to build"; }
[ -f hands/build-wake.sh ] && { bash hands/build-wake.sh >/dev/null 2>&1 && ok "juno-wake built" || bad "juno-wake failed to build"; }

echo "· Screen Recording"
if screencapture -x -t jpg /tmp/juno-preflight.jpg 2>/dev/null && [ -s /tmp/juno-preflight.jpg ]; then ok "screen capture works"; else bad "screen capture blocked: System Settings > Privacy & Security > Screen & System Audio Recording"; fi
rm -f /tmp/juno-preflight.jpg

echo "· Automation prompts (click Allow on each)"
for app in "System Events" "Finder" "Music" "Microsoft Outlook" "Calendar" "Notes"; do
  if osascript -e "tell application \"$app\" to get name" >/dev/null 2>&1; then ok "$app"; else bad "$app (denied or missing)"; fi
done
osascript -e 'tell application "System Events" to get dark mode of appearance preferences' >/dev/null 2>&1 && ok "System Events appearance" || bad "System Events appearance"

echo "· Clipboard"
printf ' ' | pbcopy && ok "clipboard cleared"

echo
if [ "$FAIL" = 0 ]; then echo "All good. Run: npm start"; else echo "Fix the ✗ items above, then run again."; fi
exit $FAIL
