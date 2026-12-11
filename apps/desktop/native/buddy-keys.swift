// buddy-keys: Buddy's push-to-talk key helper (macOS).
//
// A listen-only event tap (Input Monitoring permission, never Accessibility): it can observe keys but never block
// or change them. It reports, one JSON object per line on stdout:
//   {"permission":"granted"|"denied"}          at start and whenever it changes
//   {"key":"leftOption","down":true}           each modifier key going down or up (left/right told apart)
//   {"chord":true}                             some other key went down while a modifier was held
// It never reports or logs which non-modifier key was pressed. It exits when stdin closes (Buddy quit).
import CoreGraphics
import Foundation

func emit(_ json: String) {
    FileHandle.standardOutput.write((json + "\n").data(using: .utf8)!)
}

// Modifier keycodes -> names (TalkKeyName in packages/shared) and their device-dependent flag bits (IOLLEvent.h).
let modifiers: [Int64: (name: String, mask: UInt64)] = [
    58: ("leftOption", 0x20), 61: ("rightOption", 0x40),
    55: ("leftCommand", 0x08), 54: ("rightCommand", 0x10),
    59: ("leftControl", 0x01), 62: ("rightControl", 0x2000),
    56: ("leftShift", 0x02), 60: ("rightShift", 0x04),
    63: ("fn", 0x800000),
]
var held = Set<Int64>()
var tap: CFMachPort?

let callback: CGEventTapCallBack = { _, type, event, _ in
    // The system turns a slow or interrupted tap off; turn it back on.
    if type == .tapDisabledByTimeout || type == .tapDisabledByUserInput {
        if let t = tap { CGEvent.tapEnable(tap: t, enable: true) }
        return Unmanaged.passUnretained(event)
    }
    if type == .flagsChanged {
        let code = event.getIntegerValueField(.keyboardEventKeycode)
        if let m = modifiers[code] {
            let down = (event.flags.rawValue & m.mask) != 0
            if down != held.contains(code) {
                if down { held.insert(code) } else { held.remove(code) }
                emit("{\"key\":\"\(m.name)\",\"down\":\(down)}")
            }
        }
    } else if type == .keyDown, !held.isEmpty {
        emit("{\"chord\":true}") // which key it was is never read
    }
    return Unmanaged.passUnretained(event)
}

func startTap() -> Bool {
    let mask = CGEventMask(1 << CGEventType.flagsChanged.rawValue) | CGEventMask(1 << CGEventType.keyDown.rawValue)
    guard let t = CGEvent.tapCreate(tap: .cgSessionEventTap, place: .headInsertEventTap, options: .listenOnly,
                                    eventsOfInterest: mask, callback: callback, userInfo: nil) else { return false }
    tap = t
    let source = CFMachPortCreateRunLoopSource(kCFAllocatorDefault, t, 0)
    CFRunLoopAddSource(CFRunLoopGetCurrent(), source, .commonModes)
    CGEvent.tapEnable(tap: t, enable: true)
    return true
}

// `--check`: print whether Input Monitoring is granted and exit, without prompting (used to verify the build).
if CommandLine.arguments.contains("--check") {
    emit(CGPreflightListenEventAccess() ? "{\"permission\":\"granted\"}" : "{\"permission\":\"denied\"}")
    exit(0)
}

// Quit when Buddy goes away (stdin closes).
Thread.detachNewThread {
    while !FileHandle.standardInput.availableData.isEmpty {}
    exit(0)
}

var granted = CGPreflightListenEventAccess()
if !granted { _ = CGRequestListenEventAccess() } // shows the system prompt once
if granted && startTap() {
    emit("{\"permission\":\"granted\"}")
} else {
    emit("{\"permission\":\"denied\"}")
    // Wait for the trader to allow it in System Settings, then start.
    Timer.scheduledTimer(withTimeInterval: 2, repeats: true) { timer in
        if CGPreflightListenEventAccess() && startTap() {
            emit("{\"permission\":\"granted\"}")
            timer.invalidate()
        }
    }
}
CFRunLoopRun()
