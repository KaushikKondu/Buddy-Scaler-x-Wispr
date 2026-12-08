# Product

<!-- impeccable:product-schema 1 -->

## Platform

web

## Users

Indian retail traders who trade intraday and F&O (NSE/BSE equities, Nifty/BankNifty/Sensex options and futures, MCX) from home or an office during market hours. They understand the market but do not build algorithms or work with APIs. They use Buddy equally on a single laptop screen and at a multi-monitor desk (24" and 32" screens), with charts and option chains open alongside, and drive it mostly by voice.

## Product Purpose

A voice-first trading terminal for Zerodha, like phoning your broker. The trader says what they want in English or Hinglish ("Nifty ka 24000 CE ke 2 lots le lo", "SL cost pe kar do", "aaj ka P&L?"); Buddy understands it, resolves the exact instrument, checks it against the trader's own risk limits with deterministic code, and places it on paper or on Kite. Success: fewer fat-finger mistakes (the founding story is 900 lots entered instead of 900 quantity) and faster reaction when markets move.

## Positioning

The trader brings the market knowledge; Buddy takes care of the technology. Voice is the primary interface, not an add-on. The LLM never decides risk or touches the broker: rules parse first, Claude is only a fallback that returns typed intent, and risk limits are plain code that no confirmation can override.

## Operating Context

- Used live during market hours (09:15–15:30 IST; MCX until 23:30) while watching charts elsewhere.
- First audience: Scaler x Wispr Flow hackathon judges, who run a fresh clone with `docker compose up`, no keys, on demo prices and paper trading, and judge it in a live voice demo. Then the founder's daily tool.
- Runs on the trader's own machine with their own Kite API key and static IP.

## Capabilities and Constraints

- Mic toggle with continuous listening while on; Silero VAD in the browser; local Whisper speech-to-text; text input fallback.
- Follow-ups and memory ("make that 1 lot", "move it to 110"), clarifying questions for missing slots, re-asking uncertain numbers.
- Confirmation above a user-set threshold; hard limits block with the exact limit shown.
- Paper trading by default; live needs Kite login, risk limits and a typed "GO LIVE" (on by default in the desktop app; the web demo can't go live); a static IP is optional and checked when added.
- Must start with no `.env` and no keys and show its main screen on port 3000.

## Brand Commitments

- Name: Buddy.
- Never acts on its own: every order comes from the trader's words; no advice, no trade suggestions (personal tool for a tech-savvy investor under the NSE November 2026 notice).
- Paper vs Live must be unmistakable at a glance; live can never be switched on by voice.
- Input is English and Hinglish; every reply is concise English.
- Fully usable without the mic: text input is a complete alternative.

## Evidence on Hand

- Product brief, idea and compliance note: `hackathon/idea.txt`, `hackathon/prompt.txt`, `hackathon/impact.txt`, `hackathon/code_rules.txt`.
- No users, testimonials, performance figures or press exist yet; do not invent them. Market data in the demo is simulated and must be labelled as such.

## Product Principles

1. The trader's words are the only source of orders.
2. Safety is visible: mode, limits and what Buddy heard are always on screen.
3. Speed without surprise: clear orders execute directly; anything uncertain is asked, never guessed.
4. Voice first, never voice only.
