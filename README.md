# Buddy: a voice-first trading terminal for Zerodha

Talk to your trading terminal in English or Hinglish: *"Nifty ka 24000 CE ke 2 lots le lo"*, *"make that 1 lot instead"*, *"mera stop loss cost pe move kar do"*, *"aaj ka P&L kitna hua?"*. Buddy understands the command, resolves the exact instrument, checks it against your risk limits with plain deterministic code, and places it with paper trading or Zerodha Kite. It replies in English.

> The trader brings the market knowledge. Buddy takes care of the technology.

## Run it (one command, no keys needed)

```bash
git clone https://github.com/kondu13/buddy && cd buddy
docker compose up --build        # or: bash start-buddy.sh
# open http://localhost:3000
```

- No `.env` and no API keys are required. Without keys Buddy runs **paper trading on demo market data** (simulated prices, clearly labelled).
- Open it on **localhost** so the browser allows the microphone. On any other host the mic is disabled and text input still works.
- The first build downloads a ~190 MB multilingual Whisper model for speech-to-text.
- Click **Use demo limits** (or set your own in Settings → Risk limits). Orders are blocked until risk limits exist.

## What works without keys

| Feature | Without keys | With keys |
| --- | --- | --- |
| Voice (mic toggle, VAD, local Whisper) and text input | ✅ | ✅ |
| Rules parser (English + Hinglish) | ✅ | ✅ |
| Paper trading on simulated prices | ✅ | ✅ on real Kite prices |
| Claude fallback for unusual phrasing | "key not set" | `ANTHROPIC_API_KEY` |
| Real instruments, live prices | demo data | `KITE_API_KEY`, `KITE_API_SECRET` + Zerodha login |
| Live orders | impossible | `ALLOW_LIVE=true`, Kite login, matching static IP, typed "GO LIVE" |

Copy `.env.example` to `.env` to add keys, or paste them in **Settings → Broker & keys**. Keys pasted in the UI are stored AES-256-GCM encrypted in the data volume and are never sent back to the browser.

## Try these

| You say | Buddy does |
| --- | --- |
| Reliance ke 10 quantity buy karo | Asks intraday/delivery and market/limit, then buys 10 shares |
| Nifty ka 24000 CE ke 2 lots le lo | Asks the expiry (next 3), converts 2 lots using the real lot size |
| Make that 1 lot instead | Modifies the open order, or offers to sell the difference if filled |
| Set my stop loss at 180 → move it to 185 | Places, then moves, the stop loss |
| Mera stop loss cost pe move kar do | Stop loss at your average price |
| Aadha nikal do | Exits half the position in whole lots |
| Aaj ka P&L kitna hua? / How much margin do I have? | Answers from broker data |
| Buddy, stop trading | Kill switch: no new orders |

## How it works

```
Browser (localhost:3000)                 buddy container (port 3000)                    whisper container
mic toggle → Silero VAD → WAV ──WS──▶  speech → Whisper ───────────────────────────▶  whisper.cpp server
                                        rules parser (Hinglish lexicon, numbers)        (multilingual model)
                                        → Claude fallback (only if key set, JSON only)
                                        → context ("it", "that", "make that 5 lots")
                                        → instrument resolver (broker instrument master)
                                        → deterministic risk engine (EXECUTE / CONFIRM / BLOCK)
                                        → execution router: Paper (default) or Kite (live gate)
English reply ◀── speechSynthesis ◀──── broker-confirmed result, positions, P&L
```

Safety rules built into the code:

- **No LLM decides risk or touches the broker.** Claude only turns text into a typed intent. Any number it returns that the trader didn't say is rejected, and Claude-parsed orders always need confirmation.
- **Smart confirmation.** Clear, in-limit orders execute directly. Unclear numbers are re-asked. Orders above your threshold need "confirm <quantity>". Hard-limit breaches are blocked and cannot be overridden.
- **Quantities are explicit.** Lots convert using the instrument master's lot size. "900 quantity" means 900 shares. Buddy never multiplies silently.
- **No duplicates.** Each order has a unique tag, there's an in-flight lock, and a timeout triggers an order-book check instead of a blind retry.
- **Buddy never hears itself.** Voice detection pauses while it speaks.
- **Paper can't leak into live.** Live needs `ALLOW_LIVE=true`, a Kite session, a matching static IP and a typed "GO LIVE". It can never be switched on by voice.

## Development

```bash
pnpm install
pnpm test          # 66 unit + end-to-end tests (mock/paper broker, no real money)
pnpm build
pnpm start         # http://localhost:3000 (speech needs a whisper server at WHISPER_URL)
```

On a Mac you can run whisper.cpp natively with Metal for much faster speech-to-text and point `WHISPER_URL` at it.

Layout: `apps/server` (Fastify, conversation engine, Kite, speech), `apps/web` (React dashboard), `packages/nlu` (normalizer, grammar, resolver), `packages/risk`, `packages/broker` (paper, mock), `docker/whisper`.

## Compliance

Built as a personal tool for a "tech-savvy" retail investor (NSE notice, Nov 2026) using their own Kite API key, their own static IP and their own machine. Buddy gives no advice and never creates orders on its own; every order comes from the trader's words.

MIT licence.
