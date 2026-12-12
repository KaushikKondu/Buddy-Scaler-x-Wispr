# Floating Pill and Push-to-Talk Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A Wispr Flow-style always-on-top pill in the Buddy desktop app: hold **Left Option** (alone), speak, release, and the command goes through Buddy's normal pipeline.

**Architecture:** A tiny Swift helper (listen-only CGEventTap) reports modifier-key transitions and "another key was pressed" to the Electron main process, which forwards them to the engine. The engine owns push-to-talk state (`TalkKeyController`) and broadcasts `ptt` messages over `/ws`. A second, non-focusable panel window loads `pill.html` (same origin, same cookie), records while `ptt` is down and sends the WAV as a normal `audio` message tagged `source: "pill"`. The main window pauses its own mic during a hold.

**Tech Stack:** Swift 6 (`swiftc`, CoreGraphics), Electron 45 (`BrowserWindow type:"panel"`), Fastify + `@fastify/websocket`, React 18 + MUI (house components), Vite multi-page, vitest.

**Spec:** `docs/superpowers/specs/2026-12-11-floating-pill-push-to-talk-design.md`

## Global Constraints

- Talk key: **Left Option** (`leftOption`, keycode 58), held **alone**. Any other modifier or key during the hold cancels it.
- Holds < **250 ms** are ignored; holds or click-recordings > **30 s** are cancelled (nothing sent).
- Duplicate guard: while a PTT is active and for **1.5 s** after it ends, the engine drops `audio` messages without `source: "pill"`.
- Pill shows transcript/replies from release until **~10 s** after the last reply.
- Orders from the pill execute exactly like the main window (no extra confirmation). No change to `evaluateRisk`, AI-confirm, LIVE gating, kill switch.
- PTT pressed while Buddy is speaking: TTS stops everywhere; the utterance is `bargeIn: true` (existing rule refuses "confirm" over an unfinished read-back).
- Talk key and pill on/off are per user on this Mac (engine data folder, keyed by user id). Defaults: `leftOption`, pill on. No accounts-backend change.
- Closing the main window quits Buddy (pill, helper, engine, whisper).
- Helper never reports or logs which non-modifier key was pressed. Listen-only tap; no Accessibility permission.
- Pill mic: `echoCancellation: false`; mic stream open only while recording.
- UI: house components and theme roles only (`role()`, `layer()`, `Tag`), valve amber accent, rem sizing; nothing from the old repo.
- `ServerMessage`/`ClientMessage` changes must keep `apps/web/src/demo/localServer.ts` compiling. Pill entry is not part of the `--mode demo` build.
- Before pushing: `pnpm typecheck && pnpm test && pnpm build` (pnpm via corepack shim if not on PATH).

## Review Focus

1. **Helper dies or permission is revoked mid-hold** → the hold must end as *cancelled* (nothing sent), never as a normal release. Test in Task 1 (`helperGone()` cancels) and Task 4 (exit forwards it).
2. **Pill audio arriving for a hold that was cancelled** (chord, 30 s, helper gone) → engine drops it. Test in Task 2.
3. **Signed out, or sign-in state changes mid-hold** → keys ignored / active hold cancelled; no pill while signed out. Test in Task 2.
4. **Main window mic on during a hold** → exactly one command. Tests in Task 2 (engine guard) and Task 6 (main window pauses on `ptt`).
5. **Pill mic unavailable** (`getUserMedia` rejects) → pill shows an error state and sends nothing. Test in Task 5 (state reducer).

---

### Task 1: Push-to-talk state machine (engine, pure)

**Files:**
- Create: `apps/server/src/talk-key.ts`
- Modify: `packages/shared/src/index.ts` (message types)
- Test: `tests/talk-key.test.ts`

**Interfaces:**
- Produces (shared):
  - `export type TalkKeyName = "leftOption" | "rightOption" | "leftCommand" | "rightCommand" | "leftControl" | "rightControl" | "leftShift" | "rightShift" | "fn";`
  - `ServerMessage` adds `{ type: "ptt"; down: boolean; cancelled?: boolean; bargeIn?: boolean }`
  - `ClientMessage`: `audio` gains `source?: "pill"`; adds `{ type: "ptt"; down: boolean }` (pill click) — `speaking` already exists.
  - `HealthStatus` adds `keysPermission?: "granted" | "denied" | "unavailable"`.
- Produces (`talk-key.ts`):
  ```ts
  export class TalkKeyController {
    constructor(o: { key: () => TalkKeyName; send: (m: ServerMessage) => void; now?: () => number; enabled?: () => boolean });
    keyEvent(key: TalkKeyName, down: boolean): void;   // from the helper
    chord(): void;                                      // another key pressed during a hold
    click(down: boolean): void;                         // pill click start/stop
    helperGone(): void;                                 // helper exited / permission lost
    setSpeaking(speaking: boolean): void;               // from the main window's TTS
    tick(): void;                                       // called every ~1 s by app.ts; enforces 30 s cap
    active(): boolean;                                  // a hold is in progress
    blocksOtherAudio(): boolean;                        // active, or ended < 1.5 s ago
    acceptsPillAudio(): boolean;                        // last hold ended normally (not cancelled) < 5 s ago
    bargeIn(): boolean;                                 // the last hold started while Buddy was speaking
  }
  ```

- [ ] **Step 1: Write the failing tests** (`tests/talk-key.test.ts`, fake `now`):
  - `leftOption` down → sends `{type:"ptt",down:true}`; up after 600 ms → `{type:"ptt",down:false}` and `acceptsPillAudio()` true.
  - `rightOption`/`leftCommand` events → nothing sent.
  - down, then `keyEvent("leftCommand", true)` → `{type:"ptt",down:false,cancelled:true}`; `acceptsPillAudio()` false.
  - down, then `chord()` → cancelled, same as above.
  - down, up after 200 ms → `{type:"ptt",down:false,cancelled:true}` (< 250 ms).
  - down, `now` +30 001 ms, `tick()` → cancelled; a later up sends nothing more.
  - down, `helperGone()` → cancelled.
  - `setSpeaking(true)` then down → message has `bargeIn: true` and `bargeIn()` true; after `setSpeaking(false)`, next hold `bargeIn()` false.
  - `blocksOtherAudio()` true during hold and 1 400 ms after release, false at 1 600 ms.
  - `enabled: () => false` → key events send nothing.
  - `click(true)`/`click(false)` behaves like key down/up (incl. 30 s cap).
- [ ] **Step 2: Run** `./node_modules/.bin/vitest run tests/talk-key.test.ts` → FAIL (module not found).
- [ ] **Step 3: Add the shared types, then implement `TalkKeyController`** in `apps/server/src/talk-key.ts` (constants: `MIN_HOLD_MS = 250`, `MAX_HOLD_MS = 30_000`, `GUARD_MS = 1_500`, `PILL_AUDIO_MS = 5_000`).
- [ ] **Step 4: Run** the test → PASS. Run `cd apps/web && ../../node_modules/.bin/tsc --noEmit -p .` → 0 (localServer still compiles).
- [ ] **Step 5: Commit** `feat(ptt): push-to-talk state machine and message types`.

### Task 2: Engine wiring (app.ts)

**Files:**
- Modify: `apps/server/src/app.ts`
- Create: `apps/server/src/talk-settings.ts`
- Test: `tests/push-to-talk.test.ts` (real listener + Node's global `WebSocket`, as in `tests/voice-recording.test.ts`)

**Interfaces:**
- Consumes: `TalkKeyController` (Task 1).
- Produces:
  - `talk-settings.ts`: `export function loadTalkSettings(dataDir: string, userId: string | undefined): { key: TalkKeyName; pill: boolean }` and `saveTalkSettings(dataDir, userId, s)`; file `talk-settings.json` `{ [userId]: {key,pill} }`, mode 0600; defaults `{ key: "leftOption", pill: true }`.
  - `buildApp` return adds `talk: { keyEvent(key: TalkKeyName, down: boolean): void; chord(): void; helperGone(): void; permission(p: "granted" | "denied" | "unavailable"): void }`.
  - `AppOptions` adds `onPill?: (show: boolean) => void` — called when pill visibility should change (settings change, sign in/out, startup once signed in).
  - Routes: `GET /api/talk` → `{ key, pill, permission }`; `POST /api/talk` body `{ pill?: boolean; key?: TalkKeyName }` (guarded like other `/api` routes; signed-in only).
  - `health()` adds `keysPermission`.
- Behaviour in the `/ws` handler: `ptt` → `talk.click(down)`; `speaking` → `setSpeaking`; `audio` with `source:"pill"` → processed only if `acceptsPillAudio()`, with `bargeIn: msg.bargeIn || controller.bargeIn()`, and the `stt` audit line gets `source: "pill"`; `audio` without `source` while `blocksOtherAudio()` → dropped (audited as `audio_dropped_ptt`). `enabled` = signed in (`!needsLogin()`) and pill on. Sign-out while active → `helperGone()`-style cancel. `tick()` from the existing tick timer.

- [ ] **Step 1: Write the failing tests:**
  - key event via `ctx.talk.keyEvent("leftOption", true)` → connected socket receives `{type:"ptt",down:true}`.
  - while held, a socket `audio` message without `source` → no `stt` line in `audit.log`; an `audio_dropped_ptt` line instead.
  - after a normal release, `audio` with `source:"pill"` → `stt` line with `source:"pill"`.
  - after a chord-cancelled hold, `source:"pill"` audio → dropped.
  - `speaking:true` from a socket, hold, pill audio of text "confirm" while an AI order is pending → reply "I was still speaking. Please say confirm again." (drive the pending state with the existing `claudeSays` helper pattern from `tests/conversation.test.ts`, or assert `bargeIn` reached `Conversation.handle` by spying — builder's choice).
  - `POST /api/talk {pill:false}` → `onPill(false)` called and key events send nothing; `GET /api/talk` → `{ key:"leftOption", pill:false, ... }`; a second user id gets defaults.
  - `ctx.talk.permission("denied")` → `/api/health` `keysPermission: "denied"`.
- [ ] **Step 2: Run** `./node_modules/.bin/vitest run tests/push-to-talk.test.ts` → FAIL.
- [ ] **Step 3: Implement** `talk-settings.ts` and the wiring above in `app.ts`.
- [ ] **Step 4: Run** the new test and `tests/voice-recording.test.ts tests/conversation.test.ts` → PASS.
- [ ] **Step 5: Commit** `feat(ptt): engine push-to-talk, per-user talk settings, duplicate guard`.

### Task 3: Swift key helper, build and packaging

**Files:**
- Create: `apps/desktop/native/buddy-keys.swift`, `apps/desktop/scripts/build-keys.sh`
- Modify: `apps/desktop/package.json` (`scripts.keys`, `build.extraResources` + `mac.binaries`), `apps/desktop/scripts/dev.mjs`, `.gitignore` (`apps/desktop/vendor/keys/`)

**Interfaces:**
- Produces: binary `apps/desktop/vendor/keys/buddy-keys` (packaged: `Resources/keys/buddy-keys`). Stdout protocol, one JSON object per line:
  - `{"permission":"granted"|"denied"}` at start and on change
  - `{"key":"leftOption","down":true}` per modifier transition (names = `TalkKeyName`)
  - `{"chord":true}` when any non-modifier key goes down while any modifier is held
  - exits when stdin reaches EOF.

- [ ] **Step 1: Write `buddy-keys.swift`:** `CGEvent.tapCreate(tap: .cgSessionEventTap, place: .headInsertEventTap, options: .listenOnly, eventsOfInterest: flagsChanged | keyDown)`. Keycodes: 58 leftOption, 61 rightOption, 55 leftCommand, 54 rightCommand, 59 leftControl, 62 rightControl, 56 leftShift, 60 rightShift, 63 fn; derive down/up from the flag for that key. On `tapDisabledByTimeout/UserInput` re-enable. Permission: `CGPreflightListenEventAccess()`, else `CGRequestListenEventAccess()`, print denied, poll every 2 s. Stdin EOF → `exit(0)` (read on a background thread). Flush stdout after each line. No other output, no logging of keycodes for keyDown.
- [ ] **Step 2: Write `build-keys.sh`:** `swiftc -O -target arm64-apple-macos13 native/buddy-keys.swift -o vendor/keys/buddy-keys` (and x86_64 + `lipo` for a universal binary).
- [ ] **Step 3: Run** `bash apps/desktop/scripts/build-keys.sh && echo | apps/desktop/vendor/keys/buddy-keys` → prints a `{"permission":…}` line and exits 0.
- [ ] **Step 4: Wire packaging:** `package.json` `"keys": "bash scripts/build-keys.sh"`, `extraResources: { from: "vendor/keys", to: "keys" }`, add `Contents/Resources/keys/buddy-keys` to `mac.binaries`; `dev.mjs` runs the build script when the binary is missing (warn and continue if `swiftc` is absent). `dist` builds it too.
- [ ] **Step 5: Commit** `feat(ptt): Swift modifier-key helper and its build`.

### Task 4: Main process — helper, pill window, quitting

**Files:**
- Create: `apps/desktop/src/keys.ts`, `apps/desktop/src/pill.ts`
- Modify: `apps/desktop/src/main.ts`, `apps/desktop/src/engine.ts`
- Test: `tests/desktop.test.ts` (pure helpers only)

**Interfaces:**
- Consumes: helper protocol (Task 3); engine `talk.*` and `onPill` (Task 2).
- Produces:
  - `keys.ts`: `export function parseKeyLine(line: string): { kind: "key"; key: TalkKeyName; down: boolean } | { kind: "chord" } | { kind: "permission"; state: "granted" | "denied" } | null` and `startKeyHelper(bin: string, on: (e) => void, onGone: () => void): { stop(): void }` (restart with backoff 1 s, 2 s, 4 s, max 5 tries; `onGone` on every exit).
  - `pill.ts`: `export function pillBounds(work: {x:number;y:number;width:number;height:number}, size: {width:number;height:number}, saved?: {x:number;y:number}): {x:number;y:number;width:number;height:number}` (bottom-centre, 24 px above the work area's bottom; `saved` used only if inside `work`), `createPill(origin: string): BrowserWindow`, `showPill(show: boolean)`.
  - Parent-port messages main → engine: `{type:"key",key,down}`, `{type:"chord"}`, `{type:"keys-gone"}`, `{type:"keys-permission",state}`; engine → main: `{type:"pill",show}`.
- Pill window options (verbatim from spec): `type:"panel"`, `frame:false`, `transparent:true`, `resizable:false`, `focusable:false`, `skipTaskbar:true`, `hasShadow:false`, `acceptFirstMouse:true`, `hiddenInMissionControl:true`, same sandboxed `webPreferences` as the main window, then `setAlwaysOnTop(true,"screen-saver")`, `setVisibleOnAllWorkspaces(true,{visibleOnFullScreen:true,skipTransformProcessType:true})`, `showInactive()`. Position saved to `config.json` (`pill: {x,y}`) on `moved`.
- Quitting: on the main window's `closed`, call `app.quit()` (the pill keeps `window-all-closed` from firing). Stop the helper in `before-quit`.
- `setWindowOpenHandler` in main: additionally allow exactly `x-apple.systempreferences:com.apple.preference.security?Privacy_ListenEvent` → `shell.openExternal`.

- [ ] **Step 1: Write failing tests:** `parseKeyLine` for each line type, garbage → null, unknown key name → null; `pillBounds` bottom-centre on a 1440×900 work area, saved position kept when inside, ignored when outside (display removed).
- [ ] **Step 2: Run** `./node_modules/.bin/vitest run tests/desktop.test.ts` → FAIL.
- [ ] **Step 3: Implement** `keys.ts`, `pill.ts`; wire into `main.ts` (start helper after engine ready; forward events; `onGone` → `keys-gone`) and `engine.ts` (relay parent messages to `talk.*`; pass `onPill: (show) => parent?.postMessage({type:"pill",show})`).
- [ ] **Step 4: Run** the test → PASS; `cd apps/desktop && ../../node_modules/.bin/tsc --noEmit -p .` → 0.
- [ ] **Step 5: Commit** `feat(ptt): key helper process, floating pill window, quit with main window`.

### Task 5: Pill page

**Files:**
- Create: `apps/web/pill.html`, `apps/web/src/pill/main.tsx`, `apps/web/src/pill/Pill.tsx`, `apps/web/src/pill/state.ts`, `apps/web/src/pill/recorder.ts`
- Modify: `apps/web/vite.config.ts` (`build.rollupOptions.input = { main: "index.html", pill: "pill.html" }` except in demo mode)
- Test: `tests/pill-state.test.ts`

**Interfaces:**
- Consumes: `ptt`, `transcript`, `reply`, `health` messages; `encodeWav` from `apps/web/src/audio.ts` (move to `apps/web/src/wav.ts` if importing `audio.ts` would pull TTS/VAD into the pill — builder's choice).
- Produces:
  - `state.ts`: `type PillState = { phase: "idle" | "listening" | "processing" | "reply" | "error"; heard?: string; replies: string[]; error?: string; mode: "PAPER" | "LIVE"; until?: number }` and `pillReducer(s: PillState, e: PillEvent, now: number): PillState` with events `ptt-down`, `ptt-up`, `ptt-cancel`, `transcript`, `reply`, `mic-error`, `health`, `tick`.
  - `recorder.ts`: `startRecording(): Promise<{ stop(): Float32Array; level(): number }>` — `getUserMedia({audio:{echoCancellation:false,noiseSuppression:true,autoGainControl:true,channelCount:1}})`, `AudioContext({sampleRate:16000})`, stream stopped in `stop()`.
- Behaviour: own `WebSocket` to `/ws` (reconnect like `socket.ts`). `ptt down` → start recording; `ptt up` (not cancelled) → `stop()`, send `{type:"audio", wavBase64, source:"pill"}`; cancelled → discard. Click on the pill → send `{type:"ptt",down}` toggle. Visual: compact pill (Buddy mark + `Tag` PAPER/LIVE) → listening (amber level bars from `level()`) → processing → heard + replies, back to idle 10 s after the last reply. No TTS.

- [ ] **Step 1: Write failing reducer tests:** idle→listening on `ptt-down`; `ptt-cancel` → idle with no heard text; `transcript` then `reply` → phase `reply`, replies appended; `tick` at last-reply + 10 001 ms → idle; a second `reply` 5 s later extends `until`; `mic-error` → phase `error` with message, and a following `ptt-up` does not move to `processing`; `health` with mode LIVE → `mode:"LIVE"` in every phase.
- [ ] **Step 2: Run** `./node_modules/.bin/vitest run tests/pill-state.test.ts` → FAIL.
- [ ] **Step 3: Implement** the files above with house components (`Tag`, `role()`, `layer()`), transparent page background.
- [ ] **Step 4: Run** the test → PASS; `cd apps/web && ../../node_modules/.bin/tsc --noEmit -p . && npm run build --silent` → `dist/pill.html` exists; `npm run build:demo` still produces one file.
- [ ] **Step 5: Commit** `feat(ptt): pill page`.

### Task 6: Main window — pause on PTT, speaking signal, Voice settings

**Files:**
- Modify: `apps/web/src/socket.ts`, `apps/web/src/audio.ts`, `apps/web/src/store.ts`, `apps/web/src/components/Settings.tsx`
- Test: `tests/ptt-main-window.test.ts` (pure helper)

**Interfaces:**
- Consumes: `ptt` message; `GET/POST /api/talk`; `health.keysPermission`.
- Produces: `audio.ts` exports `onPtt(down: boolean): void` — on down: `stopSpeaking()`, `pauseListening()`, drop any in-flight VAD segment (flag checked in `onSpeechEnd`); on up/cancel: resume after 1.5 s. `speak()`/`stopSpeaking()` send `{type:"speaking", speaking}` on change. Settings → Voice: "Floating pill" switch (`POST /api/talk {pill}`), "Talk key: Left Option" (read-only text; picker later), Input Monitoring status from `health.keysPermission` with a button opening `x-apple.systempreferences:com.apple.preference.security?Privacy_ListenEvent` (shown only in the desktop app).

- [ ] **Step 1: Write the failing test** for the extracted pure helper `shouldSendVadSegment({ pttActive, pttEndedAt, now }): boolean` (false while active and < 1 500 ms after end; true otherwise).
- [ ] **Step 2: Run** `./node_modules/.bin/vitest run tests/ptt-main-window.test.ts` → FAIL.
- [ ] **Step 3: Implement** the helper and the changes above, following the existing `VoiceTab` patterns.
- [ ] **Step 4: Run** the test → PASS; `pnpm typecheck` → 0.
- [ ] **Step 5: Commit** `feat(ptt): main window pauses during push-to-talk; Voice settings`.

### Task 7: Verify, bump, push

**Files:**
- Modify: `packages/shared/src/index.ts` (`BUDDY_VERSION` → `"1.4.0 · <date>"`)

- [ ] **Step 1: Run** `pnpm typecheck && pnpm test && pnpm build` → all pass.
- [ ] **Step 2: Manual check on this Mac** (no automation for the tap): `BUDDY_ACCOUNTS_URL=http://localhost:4000 node apps/desktop/scripts/dev.mjs`; grant Input Monitoring to the dev Electron app when prompted; then: hold Left Option over Chrome and over a full-screen app → pill listens, focus stays in the other app; release → reply on the pill; Option+← while typing → nothing; main window mic on + hold → one order only; Wispr Flow on Fn unaffected; close main window → everything quits. Record results in the PR description.
- [ ] **Step 3: Commit** the version bump and push `feat/demo-fixes`.
