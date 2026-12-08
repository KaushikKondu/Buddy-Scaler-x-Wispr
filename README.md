# Buddy: a voice-first trading terminal

Talk to your trading terminal in English or Hinglish: *"Nifty ka 24000 CE ke 2 lots le lo"*, *"make that 1 lot instead"*, *"mera stop loss cost pe move kar do"*, *"aaj ka P&L kitna hua?"*. Buddy understands the command, resolves the exact instrument, checks it against your risk limits with plain deterministic code, and places it with paper trading or Zerodha Kite. It replies in English.

> The trader brings the market knowledge. Buddy takes care of the technology.

## Run it (one command, no keys needed)

```bash
git clone https://github.com/KaushikKondu/Buddy-Scaler-x-Wispr.git && cd Buddy-Scaler-x-Wispr
docker compose up --build        # or: bash start-buddy.sh
# open http://localhost:3000
```

- No `.env` and no API keys are required. Without keys Buddy runs **paper trading on demo market data** (simulated prices, clearly labelled).
- Open it on **localhost** so the browser allows the microphone. On any other host the mic is disabled and text input still works.
- The first build downloads a ~190 MB multilingual Whisper model for speech-to-text.
- Click **Use demo limits** (or set your own in Settings → Risk limits). Orders are blocked until risk limits exist.
- The web version is a single local user. Accounts are for the desktop app.

## Desktop app (Electron)

```bash
pnpm install
pnpm --filter @buddy/desktop whisper   # once: local speech-to-text (whisper.cpp) into apps/desktop/vendor
pnpm desktop                           # run the app
pnpm --filter @buddy/desktop dist      # Buddy.dmg into apps/desktop/release
```

- **Accounts:** the app signs in to Buddy's hosted accounts backend (https://buddy-accounts.onrender.com) out of the box, so it opens on a log-in / sign-up screen and each user's settings, paper trades and broker logins are kept in their account; the session token is kept in the macOS Keychain. To use another backend set `BUDDY_ACCOUNTS_URL=https://…` (or `{"accountsUrl": "https://…"}` in `~/Library/Application Support/Buddy/config.json`). Login is always required in the desktop app. If the account service is asleep or offline at start-up, Buddy shows the login screen and keeps reconnecting to restore your saved login.
- **Google sign-in** opens in your browser and comes back to the app through a `buddy://` link.
- **Kite redirect URL:** register `http://127.0.0.1:47321/api/kite/callback` in the Kite developer console. The desktop app also finishes the login if it's set to something else: it takes the token from Zerodha's hand-back in its login window, before the redirect leaves the Mac.
- Live orders go from your Mac, so they leave from your own registered static IP.

## Host it free (Render)

`render.yaml` deploys two services: **buddy**, the web version as a public paper-trading demo, and **buddy-accounts**, the accounts backend the desktop app signs in to.

### Web demo

1. Sign in at [render.com](https://render.com) with GitHub (no card needed for the free plan).
2. **New → Blueprint**, pick this repository. Render reads `render.yaml`.
3. Leave `OPENAI_API_KEY` empty (or add one for faster voice) and click **Apply**. You get a public `https://buddy-….onrender.com` link.

The hosted copy is paper trading on demo prices: live orders can only come from your own machine and static IP. The free plan is too small for the local Whisper model, so the mic uses the browser's speech recognition (Chrome or Edge). Free services sleep after 15 minutes without visits and take about a minute to wake. Settings reset when it sleeps. The web demo has no login, so anyone with the link can use it: don't add your Kite keys to a public copy.

### Accounts backend

1. Create a free Postgres at [neon.tech](https://neon.tech) and copy its connection string.
2. In the same Blueprint, fill in `DATABASE_URL`, `BUDDY_MASTER_KEY` (`openssl rand -base64 32`, keep a copy), and email: `BREVO_API_KEY` (from [brevo.com](https://www.brevo.com), free for 300 emails a day) and `EMAIL_FROM` (a sender you verified in Brevo, e.g. `Buddy <you@gmail.com>`). Email uses Brevo's HTTPS API because Render's free plan blocks SMTP. Google sign-in is optional (`GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`; redirect URI `https://<accounts address>/api/auth/callback/google`).
3. Use the service's `https://buddy-accounts-….onrender.com` address as the desktop app's accounts URL.

## What works without keys

| Feature | Without keys | With keys |
| --- | --- | --- |
| Voice (mic toggle, VAD, local Whisper) and text input | ✅ | ✅ |
| Fast cloud speech-to-text (~0.3–0.5 s), local Whisper as fallback | "key not set" | `OPENAI_API_KEY` (or any OpenAI-compatible API, e.g. Groq) |
| Rules parser (English + Hinglish) | ✅ | ✅ |
| Paper trading on simulated prices | ✅ | ✅ on real Kite prices |
| Claude fallback for unusual phrasing | "key not set" | `ANTHROPIC_API_KEY` |
| Real instruments, live prices | demo data | `KITE_API_KEY`, `KITE_API_SECRET` + Zerodha login |
| Live orders | impossible | Desktop app (or `ALLOW_LIVE=true`), Kite login, risk limits, typed "GO LIVE"; static IP optional (checked when added) |

Copy `.env.example` to `.env` to add keys. `ANTHROPIC_API_KEY` and `OPENAI_API_KEY` are Buddy's own service keys: they are set only on the server (`.env` or the environment), never in the UI, and users don't see them. Kite keys can also be pasted in **Settings → Broker & keys** (or, when signed in, are saved encrypted to the user's account); pasted keys are stored AES-256-GCM encrypted and never sent back to the browser.

## Try these

| You say | Buddy does |
| --- | --- |
| Reliance ke 10 quantity buy karo | Buys 10 shares at once: intraday, market |
| Nifty ka 24000 CE ke 2 lots le lo | Buys 2 lots of the nearest expiry, using the real lot size |
| Buy Sensex 80000 put | No quantity said: 1 lot, nearest expiry, intraday, market |
| Make that 1 lot instead | Modifies the open order, or sells the difference if it already filled |
| Sell my Nifty call / sell it off / book profit | Squares off that position at market, no confirmation |
| Square off all / sab nikal do | Exits every open position at once (allowed even with the kill switch on) |
| Set my stop loss at 180 → move it to 185 | Places, then moves, the stop loss |
| Mera stop loss cost pe move kar do | Stop loss at your average price |
| Aadha nikal do | Exits half the position in whole lots |
| Aaj ka P&L kitna hua? / How much margin do I have? | Answers from broker data |
| Buddy, stop trading | Kill switch: no new orders (square-offs still allowed) |
| Always carry forward / always ask price / reset defaults | Changes the order defaults by voice |

## How it works

```
Buddy window (Electron)                  Buddy server inside the app (127.0.0.1:47321)   whisper.cpp (Metal) in the app
mic toggle → Silero VAD → WAV ──WS──▶  speech → OpenAI Whisper API (if key) or ─────▶  whisper.cpp server
                                        rules parser (Hinglish lexicon, numbers)        (multilingual model)
                                        → Claude fallback (only if key set, JSON only)
                                        → context ("it", "that", "make that 5 lots")
                                        → instrument resolver (broker instrument master)
                                        → defaults: intraday, market, nearest expiry, 1 lot
                                        → deterministic risk engine on the in-memory snapshot (EXECUTE / BLOCK)
                                        → execution router: Paper (default) or Kite (live gate)
English reply ◀── speechSynthesis ◀──── "Done" / "Order sent", then the fill from Kite's order updates
```

Safety rules built into the code:

- **No LLM decides risk or touches the broker.** Claude only turns text into a typed intent. Any number it returns that the trader didn't say is rejected.
- **Fast execution, no confirmations.** Defaults fill whatever you don't say (intraday, market with market protection, nearest expiry, 1 lot). An order inside your risk limits goes out straight away; one that breaks a limit is blocked and can't be overridden. A number the speech model wasn't sure of is asked once. Loosening a risk limit by voice is the only thing that needs "confirm".
- **One API call per order.** Positions, orders and margins live in memory, refreshed by Kite's websocket order updates and after every order, so the risk check costs nothing. Option buys and stock orders compute margin locally; only futures and option selling ask Kite. The fill is announced when Kite reports it.
- **Square-offs are never blocked** by size, daily-loss or kill-switch limits: those exist to stop new risk, not to trap you in a position.
- **Quantities are explicit.** Lots convert using the instrument master's lot size. "900 quantity" means 900 shares. Buddy never multiplies silently.
- **No duplicates.** Each order has a unique tag, there's an in-flight lock, and a timeout triggers an order-book check instead of a blind retry.
- **Buddy never hears itself.** Voice detection pauses while it speaks.
- **Paper can't leak into live.** Live needs a Kite session, risk limits and a typed "GO LIVE", and is only available where `ALLOW_LIVE` is on (the desktop app by default, never the web demo). A static IP is optional; once added, every live order checks it. It can never be switched on by voice.

## Development

```bash
pnpm install
pnpm test          # 99 unit + end-to-end tests (mock/paper broker, no real money)
pnpm build
pnpm start         # the Buddy server alone on http://localhost:3000 (speech needs a whisper server at WHISPER_URL)
```

On a Mac you can run whisper.cpp natively with Metal for much faster speech-to-text and point `WHISPER_URL` at it.

Layout: `apps/server` (Fastify, conversation engine, Kite, speech), `apps/web` (React dashboard), `packages/nlu` (normalizer, grammar, resolver), `packages/risk`, `packages/broker` (paper, mock, market types), `packages/brokers` (broker adapters: Kite), `apps/desktop` (Electron), `apps/accounts` (accounts backend), `packages/db`, `packages/crypto`.

## Accounts backend (`apps/accounts`)

Sign up with username, email and password, email verification, login by username or email, forgot/reset password, Google sign-in for the desktop app, and per-user settings, paper trades, broker connections and audit log. Broker secrets are encrypted (AES-256-GCM).

```bash
pnpm dev:accounts                # http://localhost:4000, no setup needed
curl localhost:4000/api/health   # database, email and Google status
```

With nothing configured it uses an embedded Postgres (PGlite) in `BUDDY_DATA_DIR/db`, prints emails to its log, hides Google sign-in, and generates `AUTH_SECRET` and `BUDDY_MASTER_KEY` into the data folder. For real hosting set `DATABASE_URL` (e.g. Neon), `AUTH_SECRET`, `BUDDY_MASTER_KEY`, `ACCOUNTS_PUBLIC_URL`, `BREVO_API_KEY` and `EMAIL_FROM` (email via Brevo's HTTPS API) and, for Google, `GOOGLE_CLIENT_ID` and `GOOGLE_CLIENT_SECRET`. See `.env.example`.

| Route | What it does |
| --- | --- |
| `POST /api/auth/sign-up/email` | `{email, password, name, username}`; sends the verification email |
| `POST /api/login` | `{login, password}`; login is a username or an email; returns a bearer token |
| `POST /api/auth/request-password-reset`, `POST /api/auth/reset-password` | Forgot and reset password |
| `GET /desktop/google` | Google sign-in in the system browser, handed back to the app as `buddy://auth?ott=…` |
| `GET/PUT /api/me/settings` | Risk limits, order defaults, kill switch |
| `GET/PUT/DELETE /api/me/paper` | Paper orders and positions; DELETE resets the paper account |
| `GET /api/brokers`, `GET /api/me/brokers`, `PUT /api/me/brokers/:broker` | Supported brokers and the user's connections (secrets encrypted, never listed) |
| `GET /api/me/brokers/:id/credentials` | Decrypted credentials, only for the owner's signed-in app |
| `POST/GET /api/me/audit` | Order and settings history reported by the app |
| `DELETE /api/me` | Deletes the account and everything in it |

The desktop app authenticates with `Authorization: Bearer <token>`. There is no session until the email is verified: sign-up only sends the link, and a login before verifying answers `verify_email` (with the address) so the app can show "Check your inbox" and resend it (`POST /api/resend-verification`).

## Compliance

Built as a personal tool for a "tech-savvy" retail investor (NSE notice, Nov 2026) using their own Kite API key, their own static IP and their own machine. Buddy gives no advice and never creates orders on its own; every order comes from the trader's words.

MIT licence.
