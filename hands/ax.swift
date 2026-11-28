import Cocoa
import ApplicationServices
import Foundation

// juno-ax: fast Accessibility-API reader/presser for Juno.
// Coordinates are global logical points. All AX calls use a short messaging timeout.

let AX_TIMEOUT: Float = 0.5
_ = AXUIElementSetMessagingTimeout(AXUIElementCreateSystemWide(), AX_TIMEOUT)

// Hard watchdog: even a pathological AX server must never leave the CLI hanging.
DispatchQueue.global().asyncAfter(deadline: .now() + 1.45) {
  let timeout = "{\"ok\":false,\"error\":\"juno-ax timed out\",\"candidates\":[]}\n"
  if let data = timeout.data(using: .utf8) { try? FileHandle.standardOutput.write(contentsOf: data) }
  _exit(1)
}

let ACTIONABLE_ROLES: Set<String> = [
  "AXButton", "AXMenuItem", "AXMenuBarItem", "AXTextField", "AXTextArea",
  "AXCheckBox", "AXRadioButton", "AXPopUpButton", "AXLink", "AXTab",
  "AXCell", "AXRow",
]
let TEXT_ROLES: Set<String> = ["AXTextField", "AXTextArea"]

func cleanWhitespace(_ s: String) -> String {
  return s.split(whereSeparator: { $0.isWhitespace }).joined(separator: " ")
}

func copyAttr(_ element: AXUIElement, _ attribute: String) -> CFTypeRef? {
  var value: CFTypeRef?
  let err = AXUIElementCopyAttributeValue(element, attribute as CFString, &value)
  guard err == .success else { return nil }
  return value
}

func copyString(_ element: AXUIElement, _ attribute: String) -> String? {
  guard let value = copyAttr(element, attribute) else { return nil }
  if let s = value as? String {
    let t = cleanWhitespace(s)
    return t.isEmpty ? nil : t
  }
  if let n = value as? NSNumber { return n.stringValue }
  if let attributed = value as? NSAttributedString {
    let t = cleanWhitespace(attributed.string)
    return t.isEmpty ? nil : t
  }
  return nil
}

func copyElements(_ element: AXUIElement, _ attribute: String) -> [AXUIElement] {
  guard let value = copyAttr(element, attribute) else { return [] }
  if let arr = value as? [AXUIElement] { return arr }
  if let arr = value as? [Any] {
    return arr.map { $0 as! AXUIElement }
  }
  return []
}

func childrenOf(_ element: AXUIElement) -> [AXUIElement] {
  let visible = copyElements(element, "AXVisibleChildren")
  return visible.isEmpty ? copyElements(element, "AXChildren") : visible
}

func roleOf(_ element: AXUIElement) -> String {
  return copyString(element, "AXRole") ?? ""
}

func axPoint(_ value: CFTypeRef?) -> CGPoint? {
  guard let value = value, CFGetTypeID(value) == AXValueGetTypeID() else { return nil }
  var point = CGPoint.zero
  guard AXValueGetValue((value as! AXValue), .cgPoint, &point) else { return nil }
  return point
}

func axSize(_ value: CFTypeRef?) -> CGSize? {
  guard let value = value, CFGetTypeID(value) == AXValueGetTypeID() else { return nil }
  var size = CGSize.zero
  guard AXValueGetValue((value as! AXValue), .cgSize, &size) else { return nil }
  return size
}

func frameOf(_ element: AXUIElement) -> CGRect {
  let p = axPoint(copyAttr(element, "AXPosition")) ?? .zero
  let s = axSize(copyAttr(element, "AXSize")) ?? .zero
  return CGRect(origin: p, size: s)
}

func clipLabel(_ s: String, _ maxLen: Int = 60) -> String {
  let clean = cleanWhitespace(s)
  if clean.count <= maxLen { return clean }
  return String(clean.prefix(maxLen - 1)) + "…"
}

func directLabel(_ element: AXUIElement) -> String {
  for attr in ["AXTitle", "AXDescription", "AXValue", "AXHelp", "AXPlaceholderValue"] {
    if let s = copyString(element, attr), !s.isEmpty { return clipLabel(s) }
  }
  return ""
}

func labelOf(_ element: AXUIElement, role: String) -> String {
  let direct = directLabel(element)
  if !direct.isEmpty { return direct }
  guard role == "AXRow" || role == "AXCell" else { return "" }
  var parts: [String] = []
  for child in childrenOf(element).prefix(12) {
    let s = directLabel(child)
    if !s.isEmpty { parts.append(s) }
    if parts.count >= 3 { break }
  }
  return clipLabel(parts.joined(separator: " · "))
}

func jsonString(_ object: Any) -> String {
  let options: JSONSerialization.WritingOptions
  if #available(macOS 10.15, *) {
    options = [.withoutEscapingSlashes]
  } else {
    options = []
  }
  guard let data = try? JSONSerialization.data(withJSONObject: object, options: options),
        let s = String(data: data, encoding: .utf8) else {
    return "{\"ok\":false,\"error\":\"json encoding failed\"}"
  }
  return s
}

func printJSON(_ object: Any) {
  print(jsonString(object))
}

func round1(_ v: Double) -> Double { return (v * 10).rounded() / 10 }
func round1(_ v: CGFloat) -> Double { return round1(Double(v)) }

struct AXHit {
  let element: AXUIElement
  let index: Int
  let role: String
  let label: String
  let frame: CGRect

  var center: CGPoint { return CGPoint(x: frame.midX, y: frame.midY) }

  func treeJSON() -> [String: Any] {
    return [
      "i": index,
      "role": role,
      "label": label,
      "x": round1(frame.origin.x),
      "y": round1(frame.origin.y),
      "w": round1(frame.size.width),
      "h": round1(frame.size.height),
    ]
  }

  func resultJSON(action: String? = nil) -> [String: Any] {
    var out: [String: Any] = [
      "ok": true,
      "label": label,
      "role": role,
      "x": round1(center.x),
      "y": round1(center.y),
      "w": round1(frame.size.width),
      "h": round1(frame.size.height),
    ]
    if let action = action { out["action"] = action }
    return out
  }
}

func visibleOnScreen(_ frame: CGRect) -> Bool {
  guard frame.width > 0.5, frame.height > 0.5 else { return false }
  let screens = NSScreen.screens
  if screens.isEmpty { return true }
  return screens.contains { $0.frame.intersects(frame) }
}

func normalized(_ s: String) -> String {
  return cleanWhitespace(s).lowercased()
}

func roleKey(_ s: String) -> String {
  return String(normalized(s).filter { $0.isLetter || $0.isNumber })
}

func roleMatches(_ actual: String, hint: String?) -> Int {
  guard let hint = hint?.trimmingCharacters(in: .whitespacesAndNewlines), !hint.isEmpty else { return 0 }
  var h = roleKey(hint)
  if h.hasPrefix("ax") { h = String(h.dropFirst(2)) }
  var a = roleKey(actual)
  if a.hasPrefix("ax") { a = String(a.dropFirst(2)) }
  return a == h || a.contains(h) ? 1 : 0
}

func matchRank(query rawQuery: String, label rawLabel: String) -> Int {
  let q = normalized(rawQuery)
  let l = normalized(rawLabel)
  if q.isEmpty || l.isEmpty { return 0 }
  if l == q { return rawLabel == rawQuery ? 5 : 4 }
  if l.hasPrefix(q) { return 3 }
  if l.contains(q) { return 2 }
  return 0
}

func bestMatch(_ query: String, hits: [AXHit], roleHint: String? = nil, restrictText: Bool = false) -> AXHit? {
  var best: (hit: AXHit, rank: Int, visible: Int, role: Int, length: Int)?
  for hit in hits where !hit.label.isEmpty {
    if restrictText && !TEXT_ROLES.contains(hit.role) { continue }
    let rank = matchRank(query: query, label: hit.label)
    if rank == 0 { continue }
    let cand = (
      hit: hit,
      rank: rank,
      visible: visibleOnScreen(hit.frame) ? 1 : 0,
      role: roleMatches(hit.role, hint: roleHint),
      length: hit.label.count
    )
    guard let cur = best else {
      best = cand
      continue
    }
    if cand.rank > cur.rank ||
      (cand.rank == cur.rank && cand.visible > cur.visible) ||
      (cand.rank == cur.rank && cand.visible == cur.visible && cand.role > cur.role) ||
      (cand.rank == cur.rank && cand.visible == cur.visible && cand.role == cur.role && cand.length < cur.length) {
      best = cand
    }
  }
  return best?.hit
}

func candidateLabels(_ query: String, hits: [AXHit], roleHint: String? = nil, restrictText: Bool = false, limit: Int = 8) -> [String] {
  let scored: [(label: String, rank: Int, visible: Int, role: Int, length: Int)] = hits.compactMap { hit in
    if hit.label.isEmpty { return nil }
    if restrictText && !TEXT_ROLES.contains(hit.role) { return nil }
    let rank = matchRank(query: query, label: hit.label)
    return (
      label: hit.label,
      rank: rank,
      visible: visibleOnScreen(hit.frame) ? 1 : 0,
      role: roleMatches(hit.role, hint: roleHint),
      length: hit.label.count
    )
  }
  let sorted = scored.sorted { a, b in
    if a.rank != b.rank { return a.rank > b.rank }
    if a.visible != b.visible { return a.visible > b.visible }
    if a.role != b.role { return a.role > b.role }
    return a.length < b.length
  }
  var out: [String] = []
  var seen: Set<String> = []
  for item in sorted {
    if seen.insert(item.label).inserted { out.append(item.label) }
    if out.count >= limit { break }
  }
  return out
}

func findRunningApp(_ name: String?) -> NSRunningApplication? {
  guard let raw = name?.trimmingCharacters(in: .whitespacesAndNewlines), !raw.isEmpty else {
    return NSWorkspace.shared.frontmostApplication
  }
  let q = raw.lowercased()
  let apps = NSWorkspace.shared.runningApplications.filter { !$0.isTerminated }
  if let exact = apps.first(where: { ($0.localizedName ?? "").lowercased() == q || ($0.bundleIdentifier ?? "").lowercased() == q }) {
    return exact
  }
  if let partial = apps.first(where: { ($0.localizedName ?? "").lowercased().contains(q) || ($0.bundleIdentifier ?? "").lowercased().contains(q) }) {
    return partial
  }
  return nil
}

func activateIfNeeded(_ app: NSRunningApplication, named: String?) {
  guard let raw = named?.trimmingCharacters(in: .whitespacesAndNewlines), !raw.isEmpty else { return }
  if !app.isActive {
    _ = app.activate(options: [])
    usleep(140000)
  }
}

func focusedWindow(_ appElement: AXUIElement) -> AXUIElement? {
  if let raw = copyAttr(appElement, "AXFocusedWindow") { return (raw as! AXUIElement) }
  return copyElements(appElement, "AXWindows").first
}

func menuBarItems(_ appElement: AXUIElement) -> [AXUIElement] {
  guard let rawBar = copyAttr(appElement, "AXMenuBar") else { return [] }
  let bar = rawBar as! AXUIElement
  return childrenOf(bar).filter { roleOf($0) == "AXMenuBarItem" }
}

func collectHits(appElement: AXUIElement, includeMenus: Bool = true, budgetMs: Double = 900, maxHits: Int = 200) -> [AXHit] {
  let start = Date()
  var hits: [AXHit] = []
  let topMenuItems = includeMenus ? menuBarItems(appElement) : []
  let windowHitLimit = max(0, maxHits - topMenuItems.count)
  var queue: [(element: AXUIElement, depth: Int)] = []
  var qpos = 0
  if let window = focusedWindow(appElement) {
    queue.append((window, 0))
  }
  let maxDepth = 30
  while qpos < queue.count && hits.count < windowHitLimit && Date().timeIntervalSince(start) * 1000 < budgetMs {
    let item = queue[qpos]
    qpos += 1
    let role = roleOf(item.element)
    if ACTIONABLE_ROLES.contains(role) {
      let label = labelOf(item.element, role: role)
      if !label.isEmpty {
        hits.append(AXHit(element: item.element, index: hits.count, role: role, label: label, frame: frameOf(item.element)))
      }
    }
    guard item.depth < maxDepth else { continue }
    for child in childrenOf(item.element) {
      queue.append((child, item.depth + 1))
      if queue.count - qpos > 1200 { break }
    }
  }
  if includeMenus {
    for item in topMenuItems {
      if hits.count >= maxHits { break }
      let role = roleOf(item)
      let label = labelOf(item, role: role)
      hits.append(AXHit(element: item, index: hits.count, role: role, label: label, frame: frameOf(item)))
    }
  }
  return hits
}

func axErrorString(_ err: AXError) -> String {
  switch err {
  case .success: return "success"
  case .failure: return "failure"
  case .illegalArgument: return "illegal argument"
  case .invalidUIElement: return "invalid UI element"
  case .invalidUIElementObserver: return "invalid UI element observer"
  case .cannotComplete: return "cannot complete"
  case .attributeUnsupported: return "attribute unsupported"
  case .actionUnsupported: return "action unsupported"
  case .notificationUnsupported: return "notification unsupported"
  case .notImplemented: return "not implemented"
  case .notificationAlreadyRegistered: return "notification already registered"
  case .notificationNotRegistered: return "notification not registered"
  case .apiDisabled: return "accessibility API disabled"
  case .noValue: return "no value"
  case .parameterizedAttributeUnsupported: return "parameterized attribute unsupported"
  case .notEnoughPrecision: return "not enough precision"
  @unknown default: return "AXError \(err.rawValue)"
  }
}

func actionNames(_ element: AXUIElement) -> [String] {
  var names: CFArray?
  guard AXUIElementCopyActionNames(element, &names) == .success, let arr = names as? [String] else { return [] }
  return arr
}

func performNamedAction(_ element: AXUIElement, _ action: String) -> AXError {
  return AXUIElementPerformAction(element, action as CFString)
}

func setFocused(_ element: AXUIElement) -> AXError {
  return AXUIElementSetAttributeValue(element, "AXFocused" as CFString, kCFBooleanTrue)
}

func pressHit(_ hit: AXHit) -> (Bool, String) {
  if TEXT_ROLES.contains(hit.role) {
    let focusErr = setFocused(hit.element)
    if focusErr == .success { return (true, "focus") }
  }
  let available = Set(actionNames(hit.element))
  for action in ["AXPress", "AXConfirm", "AXPick"] {
    if available.isEmpty || available.contains(action) {
      let err = performNamedAction(hit.element, action)
      if err == .success { return (true, action) }
    }
  }
  if TEXT_ROLES.contains(hit.role) {
    let err = performNamedAction(hit.element, "AXPress")
    if err == .success { return (true, "AXPress") }
    return (false, axErrorString(err))
  }
  let err = performNamedAction(hit.element, "AXPress")
  return err == .success ? (true, "AXPress") : (false, axErrorString(err))
}

func targetAppElement(_ appName: String?) -> (NSRunningApplication, AXUIElement)? {
  guard AXIsProcessTrusted() else {
    printJSON(["ok": false, "error": "Accessibility permission is not granted to this process."])
    return nil
  }
  guard let app = findRunningApp(appName) else {
    printJSON(["ok": false, "error": appName.map { "App not running: \($0)" } ?? "No frontmost app"])
    return nil
  }
  activateIfNeeded(app, named: appName)
  let element = AXUIElementCreateApplication(app.processIdentifier)
  _ = AXUIElementSetMessagingTimeout(element, AX_TIMEOUT)
  return (app, element)
}

func collectForCommand(_ appName: String?) -> (NSRunningApplication, AXUIElement, [AXHit])? {
  guard let (app, appElement) = targetAppElement(appName) else { return nil }
  return (app, appElement, collectHits(appElement: appElement))
}

func failureJSON(query: String, hits: [AXHit], roleHint: String? = nil, restrictText: Bool = false, error: String? = nil) -> [String: Any] {
  var out: [String: Any] = [
    "ok": false,
    "candidates": candidateLabels(query, hits: hits, roleHint: roleHint, restrictText: restrictText),
  ]
  if let error = error { out["error"] = error }
  return out
}

func commandTree(_ args: [String]) {
  let appName = args.count > 0 ? args[0] : nil
  guard let (_, appElement) = targetAppElement(appName) else { exit(1) }
  let hits = collectHits(appElement: appElement)
  printJSON(hits.map { $0.treeJSON() })
}

func commandPress(_ args: [String]) {
  guard args.count >= 1 else {
    printJSON(["ok": false, "error": "usage: juno-ax press <label> [appName] [role]", "candidates": []])
    exit(2)
  }
  let label = args[0]
  let appName = args.count > 1 ? args[1] : nil
  let roleHint = args.count > 2 ? args[2] : nil
  guard let (_, _, hits) = collectForCommand(appName) else { exit(1) }
  guard let hit = bestMatch(label, hits: hits, roleHint: roleHint) else {
    printJSON(failureJSON(query: label, hits: hits, roleHint: roleHint))
    exit(1)
  }
  let (ok, actionOrError) = pressHit(hit)
  if ok {
    printJSON(hit.resultJSON(action: actionOrError))
  } else {
    printJSON(failureJSON(query: label, hits: hits, roleHint: roleHint, error: actionOrError))
    exit(1)
  }
}

func commandSet(_ args: [String]) {
  guard args.count >= 2 else {
    printJSON(["ok": false, "error": "usage: juno-ax set <label> <text> [appName]", "candidates": []])
    exit(2)
  }
  let label = args[0]
  let text = args[1]
  let appName = args.count > 2 ? args[2] : nil
  guard let (_, _, hits) = collectForCommand(appName) else { exit(1) }
  guard let hit = bestMatch(label, hits: hits, restrictText: true) else {
    printJSON(failureJSON(query: label, hits: hits, restrictText: true))
    exit(1)
  }
  _ = setFocused(hit.element)
  let err = AXUIElementSetAttributeValue(hit.element, "AXValue" as CFString, text as CFString)
  if err == .success {
    printJSON(hit.resultJSON(action: "set"))
  } else {
    printJSON(failureJSON(query: label, hits: hits, restrictText: true, error: axErrorString(err)))
    exit(1)
  }
}

func menuChildren(_ element: AXUIElement) -> [AXUIElement] {
  let role = roleOf(element)
  if role == "AXMenuBar" || role == "AXMenu" { return childrenOf(element) }
  if let menu = childrenOf(element).first(where: { roleOf($0) == "AXMenu" }) {
    return childrenOf(menu)
  }
  return childrenOf(element).filter { roleOf($0) == "AXMenuItem" }
}

@discardableResult
func openMenuElement(_ element: AXUIElement) -> Bool {
  let available = Set(actionNames(element))
  var opened = false
  for action in ["AXPress", "AXPick", "AXConfirm"] {
    if available.isEmpty || available.contains(action) {
      if performNamedAction(element, action) == .success {
        opened = true
        break
      }
    }
  }
  usleep(100000)
  return opened
}

func menuCandidates(_ query: String, items: [AXUIElement], limit: Int = 8) -> [String] {
  let hits = items.enumerated().map { AXHit(element: $0.element, index: $0.offset, role: roleOf($0.element), label: labelOf($0.element, role: roleOf($0.element)), frame: frameOf($0.element)) }
  return candidateLabels(query, hits: hits, limit: limit)
}

func bestMenuMatch(_ query: String, items: [AXUIElement]) -> AXUIElement? {
  let hits = items.enumerated().map { AXHit(element: $0.element, index: $0.offset, role: roleOf($0.element), label: labelOf($0.element, role: roleOf($0.element)), frame: frameOf($0.element)) }
  return bestMatch(query, hits: hits)?.element
}

func commandMenu(_ args: [String]) {
  guard args.count >= 1 else {
    printJSON(["ok": false, "error": "usage: juno-ax menu <path> [appName]", "candidates": []])
    exit(2)
  }
  let path = args[0]
  let appName = args.count > 1 ? args[1] : nil
  let parts = path.split(separator: ">", omittingEmptySubsequences: true).map { String($0).trimmingCharacters(in: .whitespacesAndNewlines) }.filter { !$0.isEmpty }
  guard !parts.isEmpty, parts.count <= 5 else {
    printJSON(["ok": false, "error": parts.isEmpty ? "empty menu path" : "menu path too deep", "candidates": []])
    exit(2)
  }
  guard let (_, appElement) = targetAppElement(appName) else { exit(1) }
  guard let rawMenuBar = copyAttr(appElement, "AXMenuBar") else {
    printJSON(["ok": false, "error": "menu bar unavailable", "candidates": []])
    exit(1)
  }
  let bar = rawMenuBar as! AXUIElement
  let container = bar
  var currentItems = menuChildren(container)
  var chosen: AXUIElement?
  var chosenLabel = ""
  var chosenRole = ""
  var chosenFrame = CGRect.zero
  var ancestors: [AXUIElement] = []
  var openedAncestors: Set<Int> = []
  var completedParts = 0
  let deadline = Date().addingTimeInterval(1.15)

  for (idx, part) in parts.enumerated() {
    if currentItems.isEmpty, let parent = chosen {
      if openMenuElement(parent) { openedAncestors.insert(idx - 1) }
      currentItems = menuChildren(parent)
    }
    var match = bestMenuMatch(part, items: currentItems)
    if match == nil, idx > 0, let parent = chosen {
      if openMenuElement(parent) { openedAncestors.insert(idx - 1) }
      usleep(70000)
      currentItems = menuChildren(parent)
      match = bestMenuMatch(part, items: currentItems)
    }
    guard let item = match else {
      printJSON(["ok": false, "error": "menu item not found: \(part)", "candidates": menuCandidates(part, items: currentItems)])
      exit(1)
    }
    chosen = item
    chosenRole = roleOf(item)
    chosenLabel = labelOf(item, role: chosenRole)
    chosenFrame = frameOf(item)
    completedParts = idx + 1
    if idx < parts.count - 1 {
      ancestors.append(item)
      var next = menuChildren(item)
      if next.isEmpty && Date() < deadline {
        if openMenuElement(item) { openedAncestors.insert(idx) }
        next = menuChildren(item)
      }
      currentItems = next
    }
  }

  guard completedParts == parts.count, let finalItem = chosen else {
    printJSON(["ok": false, "error": "menu item not found", "candidates": []])
    exit(1)
  }
  // Menu items are often inert while their menus are closed. Open the ancestor
  // chain root-first exactly once, then press the leaf while the menu is live.
  for (ancestorIndex, ancestor) in ancestors.enumerated() where !openedAncestors.contains(ancestorIndex) {
    if openMenuElement(ancestor) { openedAncestors.insert(ancestorIndex) }
  }
  let liveFrame = frameOf(finalItem)
  let hit = AXHit(element: finalItem, index: 0, role: chosenRole, label: chosenLabel, frame: liveFrame.width > 0 ? liveFrame : chosenFrame)
  let (ok, actionOrError) = pressHit(hit)
  if ok {
    printJSON(hit.resultJSON(action: actionOrError))
  } else {
    printJSON(["ok": false, "error": actionOrError, "candidates": [chosenLabel].filter { !$0.isEmpty }])
    exit(1)
  }
}

let argv = Array(CommandLine.arguments.dropFirst())
guard let command = argv.first else {
  printJSON(["ok": false, "error": "usage: juno-ax <tree|press|set|menu> ..."])
  exit(2)
}
let rest = Array(argv.dropFirst())
switch command {
case "tree": commandTree(rest)
case "press": commandPress(rest)
case "set": commandSet(rest)
case "menu": commandMenu(rest)
default:
  printJSON(["ok": false, "error": "unknown command: \(command)"])
  exit(2)
}
