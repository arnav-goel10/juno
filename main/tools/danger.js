'use strict';
// Flags shell commands that could do irreversible damage. Returns a reason string or null.

// Targets that make an rm -rf catastrophic: /, /*, ~, ~/, ~/*, $HOME, ${HOME}, *, ., ..
const RM_TARGET = String.raw`(?:\/|\/\*|~\/?|~\/\*|"?\$\{?HOME\}?"?\/?\*?|\*|\.\/?\*?|\.\.\/?)(?=\s|$|;|&|\|)`;
// rm with both recursive and force flags in any order/combination, e.g. -rf, -fr, -Rf, -r -f, --recursive --force
const RM_FLAGS = String.raw`(?:\s+(?:-[a-zA-Z]*[rR][a-zA-Z]*[fF][a-zA-Z]*|-[a-zA-Z]*[fF][a-zA-Z]*[rR][a-zA-Z]*|(?:-[a-zA-Z]*[rR][a-zA-Z]*|--recursive)\s+(?:-[a-zA-Z]*[fF][a-zA-Z]*|--force)|(?:-[a-zA-Z]*[fF][a-zA-Z]*|--force)\s+(?:-[a-zA-Z]*[rR][a-zA-Z]*|--recursive)))`;

const RULES = [
  [new RegExp(String.raw`(?:^|[;&|\s(])rm${RM_FLAGS}(?:\s+-\S+)*(?:\s+\S+)*?\s+${RM_TARGET}`), 'recursive force delete of a root, home or wildcard path'],
  [/(?:^|[;&|\s(])sudo(?:\s|$)/, 'uses sudo (admin privileges)'],
  [/\bdiskutil\s+(?:erase\w*|zeroDisk|randomDisk|secureErase|partitionDisk|apfs\s+delete\w*)/i, 'erases or repartitions a disk'],
  [/\bmkfs(?:\.\w+)?\b/, 'formats a filesystem'],
  [/\bnewfs_\w+/, 'formats a filesystem'],
  [/\bdd\b[^;&|]*\bof=\/dev\//, 'writes raw data to a device'],
  [/(?:^|[;&|(]|\bsudo\b|\bexec\b)\s*(?:\/sbin\/)?(?:shutdown|reboot|halt)(?:\s|$|;)/, 'shuts down or restarts the Mac'],
  [/osascript[^;&|]*(?:shut down|restart)\b/i, 'shuts down or restarts the Mac'],
  [/\bkillall\s+(?:-\S+\s+)*(?:Finder|Dock|loginwindow|WindowServer|SystemUIServer)\b/, 'kills a core macOS process'],
  [/\bgit\s+push\b[^;&|]*(?:--force\b|--force-with-lease\b|\s-f\b|\s\+\S+)/, 'force-pushes git history'],
  [/\blaunchctl\s+(?:unload|bootout|remove|disable)\b[^;&|]*\bsystem\b/i, 'unloads a system launch service'],
  [/\bchmod\s+(?:-\S*R\S*\s+)+0?777\s+\/(?:\s|$)/, 'makes the whole disk world-writable'],
  [/\bchmod\s+0?777\s+(?:-\S*R\S*\s+)+\/(?:\s|$)/, 'makes the whole disk world-writable'],
  [/\bchown\s+-\S*R\S*\s+\S+\s+\/(?:\s|$)/, 'changes ownership of the whole disk'],
  [/>\s*\/dev\/(?:disk|rdisk)\d/, 'writes raw data to a disk device'],
  [/:\(\)\s*\{\s*:\s*\|\s*:\s*&\s*\}\s*;\s*:/, 'fork bomb'],
  [/\bcsrutil\s+disable\b/, 'disables System Integrity Protection'],
];

function isDangerous(cmd) {
  if (typeof cmd !== 'string' || !cmd.trim()) return null;
  const c = cmd.replace(/\\\n/g, ' ');
  for (const [re, reason] of RULES) {
    if (re.test(c)) return reason;
  }
  return null;
}

module.exports = { isDangerous };
