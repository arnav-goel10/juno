// hands: tiny CoreGraphics input helper for Juno.
// Usage:
//   hands click X Y [left|right|middle] [count] [mods]   (mods like cmd+shift)
//   hands move X Y
//   hands drag X1 Y1 X2 Y2 [X3 Y3 ...]
//   hands scroll X Y DX DY          (pixels; DY > 0 scrolls down, DX > 0 scrolls right)
//   hands type "text"
//   hands key cmd+shift+t [enter ...]
//   hands pos
//   hands screen                    (prints logical width height scale)
// Coordinates are global logical points (top-left origin).

import AppKit
import CoreGraphics
import Foundation

let src = CGEventSource(stateID: .hidSystemState)

func fail(_ msg: String) -> Never {
    FileHandle.standardError.write((msg + "\n").data(using: .utf8)!)
    exit(1)
}

func currentPos() -> CGPoint {
    return CGEvent(source: nil)?.location ?? .zero
}

func sleepMs(_ ms: Double) {
    if ms > 0 { usleep(useconds_t(ms * 1000)) }
}

func ease(_ t: Double) -> Double {
    // easeInOutCubic
    return t < 0.5 ? 4 * t * t * t : 1 - pow(-2 * t + 2, 3) / 2
}

func post(_ type: CGEventType, _ p: CGPoint, _ button: CGMouseButton, flags: CGEventFlags = [], clickState: Int64 = 1) {
    guard let e = CGEvent(mouseEventSource: src, mouseType: type, mouseCursorPosition: p, mouseButton: button) else { return }
    if clickState > 0 { e.setIntegerValueField(.mouseEventClickState, value: clickState) }
    if !flags.isEmpty { e.flags = flags }
    e.post(tap: .cghidEventTap)
}

// Smooth eased glide from the current cursor position to `to`.
func glide(to: CGPoint, durationMs: Double = 120, dragType: CGEventType? = nil, button: CGMouseButton = .left) {
    let from = currentPos()
    let dist = hypot(to.x - from.x, to.y - from.y)
    let moveType = dragType ?? .mouseMoved
    if dist < 2 {
        post(moveType, to, button, clickState: 0)
        return
    }
    let steps = max(6, min(24, Int(durationMs / 8)))
    let per = durationMs / Double(steps)
    for i in 1...steps {
        let t = ease(Double(i) / Double(steps))
        let p = CGPoint(x: from.x + (to.x - from.x) * t, y: from.y + (to.y - from.y) * t)
        post(moveType, p, button, clickState: 0)
        sleepMs(per)
    }
}

// MARK: keys

let keyCodes: [String: CGKeyCode] = [
    "a": 0, "s": 1, "d": 2, "f": 3, "h": 4, "g": 5, "z": 6, "x": 7, "c": 8, "v": 9,
    "b": 11, "q": 12, "w": 13, "e": 14, "r": 15, "y": 16, "t": 17,
    "1": 18, "2": 19, "3": 20, "4": 21, "6": 22, "5": 23, "=": 24, "9": 25, "7": 26,
    "-": 27, "8": 28, "0": 29, "]": 30, "o": 31, "u": 32, "[": 33, "i": 34, "p": 35,
    "l": 37, "j": 38, "'": 39, "k": 40, ";": 41, "\\": 42, ",": 43, "/": 44,
    "n": 45, "m": 46, ".": 47, "`": 50,
    "enter": 36, "return": 36, "tab": 48, "space": 49,
    "backspace": 51, "delete": 51, "forwarddelete": 117, "del": 117,
    "esc": 53, "escape": 53,
    "left": 123, "right": 124, "down": 125, "up": 126,
    "home": 115, "end": 119, "pageup": 116, "pagedown": 121,
    "f1": 122, "f2": 120, "f3": 99, "f4": 118, "f5": 96, "f6": 97, "f7": 98, "f8": 100,
    "f9": 101, "f10": 109, "f11": 103, "f12": 111,
    "capslock": 57,
    "equal": 24, "plus": 24, "minus": 27, "comma": 43, "period": 47, "slash": 44,
    "backslash": 42, "semicolon": 41, "quote": 39, "grave": 50, "backtick": 50,
    "leftbracket": 33, "rightbracket": 30,
]

struct Mod { let flag: CGEventFlags; let code: CGKeyCode }
let modifiers: [String: Mod] = [
    "cmd": Mod(flag: .maskCommand, code: 55), "command": Mod(flag: .maskCommand, code: 55),
    "meta": Mod(flag: .maskCommand, code: 55), "super": Mod(flag: .maskCommand, code: 55),
    "shift": Mod(flag: .maskShift, code: 56),
    "alt": Mod(flag: .maskAlternate, code: 58), "option": Mod(flag: .maskAlternate, code: 58),
    "opt": Mod(flag: .maskAlternate, code: 58),
    "ctrl": Mod(flag: .maskControl, code: 59), "control": Mod(flag: .maskControl, code: 59),
    "fn": Mod(flag: .maskSecondaryFn, code: 63),
]

func parseMods(_ s: String) -> CGEventFlags {
    var f: CGEventFlags = []
    for part in s.lowercased().split(separator: "+") {
        if let m = modifiers[String(part)] { f.insert(m.flag) }
    }
    return f
}

func keyEvent(_ code: CGKeyCode, down: Bool, flags: CGEventFlags) {
    guard let e = CGEvent(keyboardEventSource: src, virtualKey: code, keyDown: down) else { return }
    e.flags = flags
    e.post(tap: .cghidEventTap)
}

func pressCombo(_ combo: String) {
    let parts = combo.lowercased().split(separator: "+", omittingEmptySubsequences: true).map(String.init)
    var mods: [Mod] = []
    var keys: [String] = []
    for p in parts {
        if let m = modifiers[p] { mods.append(m) } else { keys.append(p) }
    }
    if combo.hasSuffix("++") || combo == "+" { keys.append("plus") }
    var flags: CGEventFlags = []
    for m in mods {
        flags.insert(m.flag)
        keyEvent(m.code, down: true, flags: flags)
        sleepMs(4)
    }
    if keys.isEmpty {
        sleepMs(20)
    }
    for k in keys {
        if let code = keyCodes[k] {
            keyEvent(code, down: true, flags: flags)
            sleepMs(12)
            keyEvent(code, down: false, flags: flags)
        } else if mods.isEmpty {
            // Unknown key name with no modifiers: type it literally.
            typeText(k)
        } else {
            fail("unknown key: \(k)")
        }
        sleepMs(8)
    }
    for m in mods.reversed() {
        flags.remove(m.flag)
        keyEvent(m.code, down: false, flags: flags)
        sleepMs(4)
    }
}

func typeChunk(_ units: [UniChar]) {
    guard !units.isEmpty else { return }
    var buf = units
    if let d = CGEvent(keyboardEventSource: src, virtualKey: 0, keyDown: true) {
        d.flags = []
        d.keyboardSetUnicodeString(stringLength: buf.count, unicodeString: &buf)
        d.post(tap: .cghidEventTap)
    }
    if let u = CGEvent(keyboardEventSource: src, virtualKey: 0, keyDown: false) {
        u.flags = []
        u.keyboardSetUnicodeString(stringLength: buf.count, unicodeString: &buf)
        u.post(tap: .cghidEventTap)
    }
    sleepMs(10)
}

func typeText(_ text: String) {
    // Newlines and tabs are sent as real keys so apps treat them as Return/Tab.
    let normalized = text.replacingOccurrences(of: "\r\n", with: "\n").replacingOccurrences(of: "\r", with: "\n")
    var pending: [UniChar] = []
    func flush() {
        var i = 0
        while i < pending.count {
            var end = min(i + 16, pending.count)
            // do not split a surrogate pair
            if end < pending.count, UTF16.isLeadSurrogate(pending[end - 1]) { end -= 1 }
            if end <= i { end = min(i + 2, pending.count) }
            typeChunk(Array(pending[i..<end]))
            i = end
        }
        pending.removeAll()
    }
    for ch in normalized {
        if ch == "\n" {
            flush(); keyEvent(36, down: true, flags: []); keyEvent(36, down: false, flags: []); sleepMs(10)
        } else if ch == "\t" {
            flush(); keyEvent(48, down: true, flags: []); keyEvent(48, down: false, flags: []); sleepMs(10)
        } else {
            pending.append(contentsOf: Array(String(ch).utf16))
        }
    }
    flush()
}

// Block until the physical left mouse button completes a down/up cycle.
func mouseDownUpWait(timeoutMs: Double) {
    let deadline = Date().addingTimeInterval(max(0.1, timeoutMs / 1000.0))
    var sawDown = false
    while Date() < deadline {
        let down = CGEventSource.buttonState(.combinedSessionState, button: .left)
        if down {
            sawDown = true
        } else if sawDown {
            let p = currentPos()
            print("\(Int(p.x.rounded())) \(Int(p.y.rounded()))")
            return
        }
        usleep(15000)
    }
    print("timeout")
}

// MARK: commands

func num(_ s: String) -> Double {
    guard let v = Double(s) else { fail("bad number: \(s)") }
    return v
}

let args = Array(CommandLine.arguments.dropFirst())
guard let cmd = args.first else {
    fail("usage: hands click|move|drag|scroll|type|key|pos|screen ...")
}

switch cmd {
case "click":
    guard args.count >= 3 else { fail("usage: hands click X Y [button] [count] [mods]") }
    let p = CGPoint(x: num(args[1]), y: num(args[2]))
    let btnName = args.count > 3 ? args[3].lowercased() : "left"
    let count = args.count > 4 ? max(1, Int(args[4]) ?? 1) : 1
    let flags = args.count > 5 ? parseMods(args[5]) : []
    var button = CGMouseButton.left
    var downT = CGEventType.leftMouseDown, upT = CGEventType.leftMouseUp
    if btnName == "right" {
        button = .right; downT = .rightMouseDown; upT = .rightMouseUp
    } else if btnName == "middle" || btnName == "wheel" {
        button = .center; downT = .otherMouseDown; upT = .otherMouseUp
    }
    glide(to: p)
    sleepMs(25)
    // hold modifier keys for modifier-clicks
    var held: [Mod] = []
    if !flags.isEmpty {
        var f: CGEventFlags = []
        for (_, m) in modifiers where flags.contains(m.flag) && !held.contains(where: { $0.code == m.code }) {
            held.append(m); f.insert(m.flag); keyEvent(m.code, down: true, flags: f)
        }
    }
    for i in 1...count {
        post(downT, p, button, flags: flags, clickState: Int64(i))
        sleepMs(30)
        post(upT, p, button, flags: flags, clickState: Int64(i))
        if i < count { sleepMs(60) }
    }
    for m in held.reversed() { keyEvent(m.code, down: false, flags: []) }

case "move":
    guard args.count >= 3 else { fail("usage: hands move X Y") }
    glide(to: CGPoint(x: num(args[1]), y: num(args[2])))

case "drag":
    guard args.count >= 5, (args.count - 1) % 2 == 0 else { fail("usage: hands drag X1 Y1 X2 Y2 [...]") }
    var pts: [CGPoint] = []
    var i = 1
    while i + 1 < args.count { pts.append(CGPoint(x: num(args[i]), y: num(args[i + 1]))); i += 2 }
    glide(to: pts[0])
    sleepMs(40)
    post(.leftMouseDown, pts[0], .left)
    sleepMs(60)
    let segMs = max(60.0, 300.0 / Double(pts.count - 1))
    for p in pts.dropFirst() {
        glide(to: p, durationMs: segMs, dragType: .leftMouseDragged, button: .left)
    }
    sleepMs(60)
    post(.leftMouseUp, pts[pts.count - 1], .left)

case "scroll":
    guard args.count >= 5 else { fail("usage: hands scroll X Y DX DY") }
    let p = CGPoint(x: num(args[1]), y: num(args[2]))
    let dx = num(args[3]), dy = num(args[4])
    glide(to: p, durationMs: 80)
    // Split into a few events so scrolling looks smooth. CG positive = up/left, so negate.
    let n = max(1, min(12, Int(max(abs(dx), abs(dy)) / 60) + 1))
    for _ in 0..<n {
        let sy = Int32((-dy / Double(n)).rounded())
        let sx = Int32((-dx / Double(n)).rounded())
        if let e = CGEvent(scrollWheelEvent2Source: src, units: .pixel, wheelCount: 2, wheel1: sy, wheel2: sx, wheel3: 0) {
            e.location = p
            e.post(tap: .cghidEventTap)
        }
        sleepMs(16)
    }

case "type":
    guard args.count >= 2 else { fail("usage: hands type TEXT") }
    typeText(args.dropFirst().joined(separator: " "))

case "key":
    guard args.count >= 2 else { fail("usage: hands key COMBO [COMBO...]") }
    for combo in args.dropFirst() {
        pressCombo(combo)
        sleepMs(30)
    }

case "mousedown-wait":
    guard args.count >= 2 else { fail("usage: hands mousedown-wait TIMEOUT_MS") }
    mouseDownUpWait(timeoutMs: num(args[1]))

case "pos":
    let p = currentPos()
    print("\(Int(p.x.rounded())) \(Int(p.y.rounded()))")

case "screen":
    let b = CGDisplayBounds(CGMainDisplayID())
    let scale = NSScreen.main?.backingScaleFactor ?? 1
    print("\(Int(b.width)) \(Int(b.height)) \(scale)")

default:
    fail("unknown command: \(cmd)")
}
