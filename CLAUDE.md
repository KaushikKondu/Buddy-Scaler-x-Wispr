# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## What this is

Buddy is a voice-first trading terminal for Zerodha. The trader speaks or types English or Hinglish, Buddy parses it into a typed intent, resolves the instrument, runs a deterministic risk check, and places the order on a paper broker (default) or Kite (live, heavily gated). Replies are always in English. The app must start with **no `.env` and no keys**. It then runs paper trading on simulated demo market data. `scripts/verify-fresh-clone.sh` checks this.

## Commands

pnpm monorepo, Node >= 22 (`.nvmrc`), pnpm 10.

```bash
pnpm install
pnpm test                                   # vitest run (all tests in tests/)
pnpm vitest run tests/nlu.test.ts           # one file
pnpm vitest run -t "Hinglish equity order"  # one test by name
pnpm --filter @buddy/server typecheck       # server only
pnpm typecheck                              # all workspaces
pnpm build                                  # web (vite) then server (esbuild bundle to apps/server/dist)
pnpm start                                  # node apps/server/dist/index.js on :3000; serves apps/web/dist
pnpm dev                                    # server via tsx watch + vite on :5173 (proxies /api and /ws to :3000)
pnpm --filter @buddy/web build:demo         # single-file HTML demo (apps/web/dist-demo), whole engine runs in-browser
docker compose up --build                   # full stack incl. whisper container; `docker compose watch` for rebuild-on-change
pnpm desktop                                # Electron app (apps/desktop/scripts/dev.mjs); signs in to buddy-accounts.onrender.com; BUDDY_ACCOUNTS_URL=http://localhost:4000 to override; login is always required
pnpm dev:accounts                           # accounts backend on :4000 (embedded Postgres unless DATABASE_URL)
```

There is no CI workflow. Before pushing, run `pnpm typecheck && pnpm test && pnpm build`; `scripts/verify-fresh-clone.sh` checks that a fresh clone starts with no keys. A gitleaks pre-commit hook is configured.

## Architecture

```
apps/server   Fastify + @fastify/websocket. app.ts wires everything; conversation.ts is the dialogue engine
apps/web      React 18 + MUI 7 (styled as Material Design 3) + zustand UI, Silero VAD in the browser, sends WAV/text over /ws
packages/shared  Types shared by all (ParsedIntent, OrderRequest, ServerMessage/ClientMessage, RiskSettings) + BUDDY_VERSION
packages/nlu     normalize (Hinglish lexicon, Devanagari→Latin, spoken numbers) → grammar.parseCommand → ParsedIntent; InstrumentResolver (fuse.js over instrument master); mergeIntent
packages/risk    evaluateRisk(): pure, deterministic EXECUTE / BLOCK; DEMO_RISK
packages/broker  Broker interface + PaperBroker + MockBroker (KiteBroker lives in apps/server/src/kite)
apps/accounts    Accounts backend: Fastify + Better Auth (email/password, username, verification, reset, Google, bearer tokens), /api/me/* per-user routes; email via Brevo HTTPS API (mailer.ts; Render free blocks SMTP), log-only without BREVO_API_KEY
packages/db      Drizzle schema + SQL migrations (packages/db/migrations, `pnpm --filter @buddy/db generate`); Postgres via DATABASE_URL, else embedded PGlite
packages/crypto  AES-256-GCM seal/open for broker secrets, bound to user + connection; key ring for rotation
packages/brokers Broker adapters (adapter.ts) + Kite (kite/) + IpGuard; MarketData/indianMarketOpen live in packages/broker
apps/desktop     Electron app (main's shell): engine.ts runs buildApp in a utilityProcess on 127.0.0.1:47321 behind the local-auth cookie lock. For accounts, main.ts keeps the session token in the Keychain (safeStorage) and passes it over the parent port, opens Google sign-in in the browser and forwards buddy://auth?ott=… to the engine; ACCOUNTS_URL comes from engine-env.ts accountsUrl() (defaults to DEFAULT_ACCOUNTS_URL)

With ACCOUNTS_URL set, apps/server/src/account.ts (AccountLink) signs one user in against apps/accounts: settings, paper book (PaperBroker.exportBook/importBook), Kite credentials and the audit log come from and go to the backend; every /api route except /api/account*, /api/health and /api/state refuses until signed in. Sign-in needs a verified email (Better Auth requireEmailVerification), so the UI stays on AuthScreen (log in / sign up / check your inbox) until then. Without it the server is a single local user (settings.json), as before. State-changing requests and the websocket are refused from foreign Origins.
```

Workspace packages are consumed **as TypeScript source**: `main` points at `src/index.ts`, and each consumer aliases `@buddy/*` to the source (in `vitest.config.ts`, `apps/web/vite.config.ts` and the esbuild `--alias` flags in `apps/server/package.json`). If you add a package, add it to all three.

**Request flow:** `/ws` message (`text` or `audio`) → `WhisperClient` (audio only, biased with resolver vocabulary) → `Conversation.handle()` → `normalize`/`parseCommand` → optional `ClaudeFallback` (only when rules find no action and a key is set) → slot-filling questions (`askUser`) → `InstrumentResolver` → `evaluateRisk` → `Broker.placeOrder`. Results go out through `send()` as `ServerMessage`s to every connected socket.

**`Conversation` takes all of its dependencies through the injected `ConversationDeps`**: resolver, market, broker, mode, liveGate, risk, killSwitch, claude, send, prefs and so on. It has no I/O of its own. That lets the same class run in two hosts:
- `apps/server/src/app.ts`: the real server with Kite, Whisper and Claude.
- `apps/web/src/demo/localServer.ts`: a browser-only backend for the `VITE_DEMO` build, imported from `apps/server/src/...` by relative path. **Changes to `ConversationDeps` or to `DemoMarket` must keep this file compiling.** `apps/web/src/socket.ts` picks between the two.

Conversation state is layered. Working memory is `draft`/`ask`, kept 5 min. `last` is the last blocked or cancelled attempt, so the trader can correct it ("make it 1 lot"). `ctx` holds "it/that" references for 10 min. `turns` is recent dialogue. Persistent `prefs` (voice-set defaults) are saved in `settings.json`. Pending confirmations expire after 15 s. Echo detection (`isEcho`) drops Buddy's own TTS coming back through the mic.

**Web UI** (`apps/web/src`): `store.ts` (zustand) is fed only by `socket.ts`, which handles every `ServerMessage`; `audio.ts` owns mic/VAD/TTS. On top of that:
- `theme/`: the "All India Radio, after dark" world (dark only) on MUI's Material Design 3 components. `world-tokens.ts` holds the hand-set colour roles: one eleven-step black ramp for every neutral, valve amber (#ffb000) as the only accent, phosphor green / warm red only for money and side. `theme.ts` maps them onto MUI and restyles components as M3 (pill buttons plus a `tonal` variant, tabs, dialogs, switch). In components use `role("surfaceContainerHigh")`, `layer()` and palette names, never raw hex. Icons and icon controls (24px icons, 40px icon buttons, 56px mic FAB) stay fixed px; everything else is rem.
- **Sizing is fluid, never fixed px.** The root font size scales with viewport width (`fluidRoot` in `tokens.ts`: 16px at 1920 wide, about 18.75px at 2560, capped at 20px), and spacing, type and shapes are all in rem. The dashboard has no max width, and grid row height and gap are computed from the window (`useGridMetrics` in `Dashboard.tsx`), so a 24" and a 32" monitor show the same layout. Each panel body is a CSS size container named `panel`: size panel content with `cqi` units or `@container panel` queries. TT Commons Pro is licensed and loaded from `public/fonts/` (see the README there); a missing file falls back to the system font. JetBrains Mono comes from `@fontsource`.
- `ui/`: the house components (`ConsoleCard`, `WidgetFrame`, `Tag`, `Eyebrow`, `FreshnessMeter`, `ConfirmDialog`, `CopyButton`, `EntityText`), the voice visuals `TuningDial` (live mic pitch, driven by `src/voice.ts`) and `MagicEye` (today's P&L), and `backgrounds/Grille` (speaker-grille dots on the grid's cell corners, tinted by P&L, rippling with voice). Build new UI from these rather than raw MUI styling.
- `tour/`: the onboarding tour. `steps.ts` lists the steps (target = a `data-tour` attribute on a real element, optional page, `waitFor`/`skipIf`/`liveBody`); `Tour.tsx` is the non-blocking overlay. It auto-starts once per browser (`buddy.tour.v1`) and replays from the header ? or Settings → Display. The tour must never send a command or place an order itself; waiting steps only watch the store. If you rename or move a tagged element, keep its `data-tour` attribute.
- `dashboard/`: `panels.tsx` is the registry of panels and pages (Trade · Risk) with their default 12-column layouts; `Dashboard.tsx` is the react-grid-layout grid (drag by the panel title; layouts saved per page in localStorage `buddy.layout.v1`; Auto fit, Fit window, View details, Reset layout). Panel bodies live in `dashboard/panels/` and accept `details` for the View details variant. To add a panel: write the component, register it in `PANELS`, and place it in a page's `layout`.
- The server still emits display-only `trace` messages (`Conversation.trace()`, `app.ts`) at each stage and the store keeps them in `trace`; no panel renders them since the Flow page was removed. They must never affect decisions.

**Market data:** `MarketData` interface (`apps/server/src/market/types.ts`), with `DemoMarket` (seeded simulated prices) or `KiteMarket`. After a Kite login, `connectKite` swaps the market, rebuilds the resolver from the real instrument master, and creates `KiteBroker`. `PaperBroker` fills against whichever market is active.

**Persistence** lives in `BUDDY_DATA_DIR` (default `./data`, `/data` in docker; the desktop app uses Electron's userData folder): `settings.json` (risk + prefs), `audit.log` (JSONL of every utterance and reply), and `SecretStore` (AES-256-GCM encrypted keys pasted in the UI). Env vars override stored secrets. `config.ts` treats `.env.example` placeholder values (`your_*`, etc.) as unset.

## Safety invariants (do not break)

- The LLM never decides risk or touches the broker. Claude only returns a zod-validated intent. `numbersAreGrounded` rejects any number the trader didn't say. Claude-parsed intents carry `source: "CLAUDE"` (kept through `mergeIntent`) and always wait for "confirm": orders in `prepareOrder` (exact order read back, risk re-checked on confirm), cancel/modify/square-off-all in `process()`. Rule-parsed orders inside limits stay instant.
- `evaluateRisk` stays pure and deterministic: EXECUTE inside every limit, BLOCK otherwise, and nothing overrides a block. With no risk settings every new order is blocked; closing a position is always allowed.
- Lots are converted only through the instrument's lot size. Never multiply a quantity silently.
- Each order gets a unique tag (`newTag`), and the `busy` lock prevents duplicates. On timeout, reconcile with `findByTag` and do not retry blindly.
- Live order sends (place/modify/cancel) go through one `OrderRateLimiter` (`rateLimited` in `packages/broker`): at most 8 in any rolling second, under Kite's and SEBI's 10/s. Never batch around it.
- LIVE mode needs `ALLOW_LIVE=true` (on by default in the desktop app via engine-env.ts, off for the web server/demo), a connected Kite session, risk limits set, and the typed "GO LIVE" via `/api/mode`. The static IP is optional: when one is added (`IpGuard`) it must match (mismatch or unknown blocks); when none is added it isn't checked (Zerodha rejects orders from unregistered IPs anyway). It can never be enabled by voice. `liveGate` re-checks before every live order.
- Keys are never echoed back to the browser. Fastify logger redaction covers key fields.

## Testing

Tests live in root `tests/`, not inside packages. End-to-end tests build the real app with `buildApp({ config: loadConfig({ BUDDY_DATA_DIR: tmp }), tickMs: 0, whisperHealth: false })`, set `DEMO_RISK` via `/api/risk`, then drive conversations through `POST /api/command` (`app.inject`), which returns the reply texts. New conversational behaviour should get a test in `tests/conversation.test.ts` in this style.

## Versioning

`BUDDY_VERSION` in `packages/shared/src/index.ts` is shown in Settings and compared between page and server to detect a stale build. Bump it when shipping user-visible changes.
