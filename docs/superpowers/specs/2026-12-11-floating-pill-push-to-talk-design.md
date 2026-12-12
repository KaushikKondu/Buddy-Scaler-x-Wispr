# Floating pill and push-to-talk (Wispr Flow-style) — design

Date: 11 Dec 2026 · Branch: `feat/demo-fixes` · Desktop app (macOS) only

## Intent

The trader wants to place Buddy orders by voice **without switching to Buddy's window**, the way Wispr Flow lets
you dictate into any app: a small always-on-top pill floats over Chrome, Zoom, full-screen apps; you **hold the
talk key, speak, release**, and Buddy acts. "It should be the same as how Wispr Flow does it."

Second benefit: speed. The main window today waits for 1 s of silence before it sends audio (Silero VAD
`redemptionFrames`). With a held key Buddy knows the utterance ended the moment the key goes up, so that second
disappears.

## Decisions taken with the trader

1. **Orders from the pill behave exactly like the main window (option A).** Rule-parsed orders inside the risk
   limits execute instantly; no extra confirmation step for pill-originated orders. All existing safety invariants
   stay as they are: AI-parsed commands still wait for "confirm", `evaluateRisk` still blocks, LIVE mode is still
   turned on only in the app (never by voice), the kill switch still applies.
2. **Hotkey = hold a modifier key, implemented with a small native Swift helper (approach 1).**
3. **Not Fn: Buddy uses a different key from Wispr Flow** (the trader runs Wispr on Fn; the helper can only listen,
   so one Fn press would have Wispr type the order into the focused app while Buddy places it). Talk key on the trader's Mac:
   **Left Option** (trader's choice, 11 Dec). The key must be changeable **per user in Settings later on**; this version ships the default
   and keeps the key a setting internally, so the picker is a small follow-up.
4. **Talk key while Buddy is speaking: the key stops Buddy talking, and the existing barge-in rule still applies**
   — a "confirm" said over a read-back Buddy hadn't finished is refused ("I was still speaking. Please say confirm
   again."), as today.
5. **Closing the main window quits Buddy**, pill included, as today (a trading terminal: no trading without the
   positions and risk panel on screen).

## Approaches considered (hotkey)

| | How | Trade-off | Picked |
|---|---|---|---|
| 1 | Bundled Swift helper with a listen-only CGEventTap on modifier keys; reports key down/up | Can hold any modifier, Fn included (Electron can't see modifier-only holds or Fn); watches modifier keys only; needs **Input Monitoring** permission; Mac only; unsigned dev builds may re-prompt | **Yes** — Wispr's own pattern (Electron + Swift helper) |
| 2 | `uiohook-napi` npm native module on a normal combo (e.g. Right Option) | No Swift, Windows later; can't do Fn; sees every keystroke; native-module ABI upkeep | No |
| 3 | Electron `globalShortcut`, press to start / press to stop | No native code; no key-up so no hold-to-talk | No |

## Goals

- A pill window that floats above every app, including full-screen apps and all Spaces, **without taking focus**
  from the app the trader is in.
- Hold the talk key (**Left Option**) → pill shows "listening" with a live level/waveform; release → audio goes to
  the engine; the pill shows what was heard and Buddy's reply.
- The pill always shows the trading mode (**PAPER** / **LIVE**) so a live order is never placed unknowingly.
- Clicking the pill toggles talk (click to start, click to stop) as a mouse alternative.
- A settings section to turn the pill on/off and fix the Input Monitoring permission if missing.
- No duplicate orders: while the talk key is held, the main window's always-on mic must not also send the same
  speech.

## Non-goals (this version)

- Text insertion / dictation into other apps (Wispr's main feature) — Buddy's commands go to its own engine.
- The per-user talk-key picker in Settings (trader: "later on"). v1 ships Left Option; the helper already reports
  every modifier key, so the picker is a UI + one stored value.
- Double-tap "hands-free" mode, key combos (e.g. Option+Space). *(My call: v1 is hold-to-talk + click-to-toggle.)*
- Windows/Linux. Buddy only builds for macOS today.
- Accessibility permission, reading other apps' context, an *active* (key-suppressing) event tap.
- Code signing / notarization (separate packaging work).

## Anti-goals (would be a failure even if it "works")

- A held-key command placing **two** orders (main window VAD + pill).
- A stuck key (lost key-up) silently sending a long recording as a command.
- The helper seeing or logging ordinary typing.
- The pill stealing focus or pulling the trader out of a full-screen app.
- Any new path that places orders outside `Conversation` (risk check, audit, rate limiter all bypassed).

## Constraints from the codebase

- Main window: sandboxed, no preload, no Node; the engine (utility process) authenticates pages with the per-launch
  `DESKTOP_COOKIE` (HttpOnly) and refuses foreign Origins. `lockPermissions` allows `media` for Buddy's own origin
  only — the pill page is the same origin, so it can use the mic.
- Engine ↔ main talk over the utility-process parent port (`postMessage`); `engine.ts` handles `auth`, `stop`,
  `google`. Audio commands already arrive over `/ws` as `{ type: "audio", wavBase64 }` and go through STT →
  `Conversation.handle(..., { voice: true })` → risk → broker, with the audit log (and, since this branch, the
  saved voice clip).
- Web UI rules (`apps/web/CLAUDE.md`, memory "UI stays consistent"): house components, `role()`/`layer()` theme
  roles, valve amber as the only accent, rem sizing, no UI from the old repo. The pill must look like Buddy.
- `ConversationDeps` / `ServerMessage` changes must keep `apps/web/src/demo/localServer.ts` compiling.

## Design

### Pieces

```
Swift helper (buddy-keys)  --JSON lines on stdout-->  Electron main  --postMessage-->  engine
   listen-only CGEventTap                              spawns helper,                   broadcasts
   flagsChanged: modifier keys,                       shows pill window                { type:"ptt", down }
   permission check/request                                                              to every /ws client
                                                                                              |
                         pill window (same origin, own page)  <-------------------------------+
                         on ptt down: open mic, record PCM          main window: on ptt down,
                         on ptt up:   WAV -> /ws {type:"audio", source:"pill"}   pause its own VAD
```

### 1. Swift helper `buddy-keys` (apps/desktop/native/buddy-keys.swift)

- One small Swift file compiled with `swiftc` into `apps/desktop/vendor/keys/buddy-keys` by a build script
  (`scripts/build-keys.sh`), run by `dev.mjs` if the binary is missing and by `dist`. Packaged under
  `extraResources` like whisper, and listed in electron-builder `mac.binaries`.
- Creates a **listen-only** `CGEventTap` for `flagsChanged` only. Reports transitions of the modifier keys by
  side — Right/Left Option (61/58), Right/Left Command (54/55), Right/Left Control (62/59), Right/Left Shift (60/56),
  Fn (63) — as one JSON line each: `{"key":"rightOption","down":true}`. Which one is the talk key is decided by the
  engine (so the future per-user picker needs no helper change).
- **Only a hold of the talk key on its own is push-to-talk.** Left Option is also used while typing (Option+←/→ to
  jump words, Option+letter for special characters), so the tap also listens to `keyDown` **only to notice that
  some other key was pressed** during a hold; it then emits `{"chord":true}` and the engine cancels that hold
  (recording discarded, nothing sent). Another modifier going down during the hold cancels it too. The helper never
  reports or logs which key was pressed; the keyDown handler is a single boolean. *(My call, needed for Left Option.)*
- Never reads key-down/key-up of ordinary keys; never logs.
- At start: `CGPreflightListenEventAccess()`; if false, `CGRequestListenEventAccess()` and emit
  `{"permission":"denied"}`, then poll every 2 s and start the tap once granted (`{"permission":"granted"}`).
  If the tap is disabled by the system (timeout/user input), re-enable it.
- Exits when stdin closes (parent gone).

### 2. Electron main (apps/desktop/src/main.ts + new keys.ts / pill.ts)

- Spawn the helper after the engine is ready; restart it if it dies (backoff, max a few times). Forward each key
  event to the engine: `engine.postMessage({ type: "key", key, down })`, and permission state likewise.
- Create the **pill window** when the setting is on:
  `type: "panel"`, frameless, transparent, `focusable: false`, `resizable: false`, `skipTaskbar`, `hasShadow: false`,
  `acceptFirstMouse: true`, `hiddenInMissionControl: true`, `alwaysOnTop` at level `"screen-saver"`,
  `setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true, skipTransformProcessType: true })`,
  shown with `showInactive()`. Same sandboxed `webPreferences` as the main window, no preload. Loads
  `${origin}/pill.html`; the session already carries the cookie.
- Position: bottom-centre of the display under the mouse at launch, ~24 px above the Dock/bottom edge; draggable;
  position saved in the existing `config.json` in userData. *(My call.)*
- Size: idle ~ 7 rem × 2 rem; expands while listening/showing a reply (main resizes the window on request from the
  pill via the engine, or the pill uses a fixed max box with a transparent margin and `setIgnoreMouseEvents(true,
  { forward: true })` outside the visible pill — builder's choice; must stay click-through outside the pill).

### 3. Engine (apps/desktop/src/engine.ts + apps/server/src/app.ts)

- `engine.ts` handles `{ type: "key" }` / `{ type: "keys-permission" }` from the parent and calls a new function
  returned by `buildApp`, e.g. `talkKey(key, down)` / `keysPermission(state)`.
- `app.ts`:
  - Talk key and pill on/off are settings **per user on this Mac**: stored in the engine's local data folder keyed
    by the signed-in user id (no accounts-backend change, no redeploy; the backend's prefs schema only accepts
    `product`/`orderType`). Defaults: talk key **Left Option**, pill **on**. *(My call, refined by "for each user".)*
  - On a key event for the chosen key: broadcast `ServerMessage { type: "ptt", down: boolean, startedAt }` to every
    socket. Ignored when signed out (`needsLogin()`), as all voice is.
  - **Stuck-key guard:** if `down` lasts > 30 s, broadcast `{ type: "ptt", down: false, cancelled: true }` — the pill
    discards the recording.
  - **Duplicate guard (belt and braces):** while a PTT is active (and for 1.5 s after it ends), drop `audio` messages
    that don't carry `source: "pill"`.
  - Health/state exposes `keysPermission: "granted" | "denied" | "unavailable"` for Settings.
  - Tells the main process to show/hide the pill when the setting changes or the user signs in/out (parent port
    message), so the main process owns the window. No pill while signed out.
  - Clicking the pill to talk goes through the same path: the pill sends `{ type: "ptt", down }` over `/ws`, the
    engine broadcasts it like a key event (so the main window pauses and the duplicate guard is on). Click-started
    recordings are capped at 30 s like held ones.
  - **Talk key while Buddy is speaking:** a `ptt down` makes every window stop text-to-speech at once, and the
    resulting utterance is marked as barge-in (`bargeIn: true` on the audio message), so Conversation's existing
    rule refuses a "confirm" said over an unfinished read-back. Echo detection (`isEcho`) still applies.
- Audio from the pill goes through the existing `audio` handler unchanged (same STT, Conversation, audit, saved
  clip); `ClientMessage` gains an optional `source: "pill"`. The `stt` audit line records `source`.

### 4. Pill page (apps/web, new entry `pill.html` → `src/pill/`)

- A second Vite entry; tiny React page using the theme and house components (no dashboard, no tour, no TTS).
- Own websocket to `/ws`, listening to `ptt`, `transcript`, `reply`, `state`, `health` (mode).
- **States:** idle (compact pill: Buddy mark + PAPER/LIVE tag) → listening (amber, live level bars from an
  AnalyserNode) → processing → reply (heard text + Buddy's reply, ~4 s, then back to idle) → error.
- **Mic:** opens `getUserMedia` on `ptt down` (or click), records 16 kHz mono PCM, closes the stream on up, so
  the macOS mic indicator is lit only while talking. Encodes with the existing `encodeWav`; ignores holds
  < 250 ms (accidental taps). `echoCancellation: false` (research: Apple voice processing can cut Zoom's input).
- Click on the pill: toggle start/stop talk (same send path).
- Replies are spoken by the main window as today (it receives the same messages); the pill does not speak.
- What the pill shows: the transcript and Buddy's replies from the moment the trader lets go until ~10 s after the
  last reply (covers slot-filling questions and the "Filled…" message that follows an order). Replies outside that
  window (unrelated alerts) stay in the main window as today. No correlation id needed. *(My call.)*

### 5. Quitting

- Closing the main window quits Buddy (engine, whisper, helper, pill). Because the pill is also a window,
  `window-all-closed` no longer fires when the main window closes; main must quit explicitly on the main window's
  `closed`.

### 6. Main window

- On `ptt down`: pause its VAD (`pauseListening`) and drop anything already captured; on `ptt up`: resume.
- **Settings → Voice:** "Floating pill" on/off, the talk key shown (Left Option; picker later), permission status
  with a button that opens System Settings → Privacy & Security → Input Monitoring
  (`x-apple.systempreferences:com.apple.preference.security?Privacy_ListenEvent`). Built from existing Settings
  patterns. On `ptt down` it also stops any text-to-speech in progress.

## Testing

- Engine tests (vitest, root `tests/`): talk-key event → `ptt` broadcast; other keys ignored; a second modifier
  or any other key (chord) during the hold cancels it; stuck-key cancel after 30 s (fake timers); non-pill audio dropped during PTT; pill
  audio accepted and audited with `source: "pill"`; a "confirm" via the pill during a read-back is refused as
  barge-in; signed-out ignores keys; per-user talk-key setting.
- Pill page logic (state machine, < 250 ms ignore) as plain functions with unit tests.
- Manual on this Mac (no automation possible for the tap/permission): permission prompt flow; hold Left Option over
  Chrome, a full-screen app and a Zoom/Meet call; pill doesn't steal focus; mic indicator only while held; no double
  order with the main window mic on; Option+arrow while typing in another app starts nothing; Wispr Flow on Fn unaffected; closing the main window quits everything.

## Left to the builder

- File layout inside `apps/desktop/src` and `apps/web/src/pill/`; exact pill dimensions and animation, within the
  theme.
- How the pill window resizes (resize via main vs fixed transparent box with click-through).
- Helper restart/backoff details.
