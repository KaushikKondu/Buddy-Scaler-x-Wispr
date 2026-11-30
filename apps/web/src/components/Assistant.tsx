import { useEffect, useRef, useState } from "react";
import type { UiState } from "@buddy/shared";
import { bargeInActive, useBuddy } from "../store";
import { micOff, micOn, stopSpeaking } from "../audio";
import { send } from "../socket";
import { inr, prettySymbol } from "../format";
import { CloseIcon, MicIcon, MicOffIcon, SendIcon } from "./Icons";

const LABEL: Record<UiState, string> = {
  idle: "Mic is off", listening: "Listening", processing: "Thinking", responding: "Speaking", clarification: "Waiting for your answer",
  executing: "Placing order", completed: "Done", error: "Needs attention",
};
const EXAMPLES = ["Nifty 24000 CE 2 lots le lo", "Buy Sensex 80000 put", "Sell my Nifty call", "Make that 1 lot instead", "Square off all", "Aaj ka P&L kitna hua?"];
const secs = (ms: number) => (ms < 1000 ? `${Math.round(ms)} ms` : `${(ms / 1000).toFixed(1)} s`);

export function Assistant() {
  const { chat, uiState, micOn: on, micError, card, speaking, draftText } = useBuddy();
  const bargeIn = bargeInActive();
  const [text, setText] = useState("");
  const feed = useRef<HTMLDivElement>(null);
  useEffect(() => { const el = feed.current; if (el) el.scrollTo({ top: el.scrollHeight, behavior: "smooth" }); }, [chat.length, card]);
  const state: UiState = speaking ? "responding" : uiState;
  const submit = (t: string) => { const v = t.trim(); if (v) { send({ type: "text", text: v }); setText(""); } };

  return (
    <section className="assistant">
      <div className="feed" ref={feed}>
        {chat.length === 0 ? (
          <div className="welcome">
            <h1>What would you like to trade?</h1>
            <p>Speak or type in English or Hinglish. Unless you say otherwise Buddy uses intraday, market, nearest expiry and 1 lot, and an order inside your risk limits goes out straight away.</p>
            <div className="suggestions">
              {EXAMPLES.map((e) => <button key={e} onClick={() => submit(e)}>{e}</button>)}
            </div>
          </div>
        ) : chat.map((c) => (
          <div key={c.id} className={`msg ${c.who}`}>
            {c.who === "buddy" && <span className="avatar" aria-hidden />}
            <p>{c.text}{c.who === "trader" && c.source === "voice" && <small> · voice</small>}
              {c.timing && <small className="timing" title="Speech-to-text, then from hearing you to Buddy's answer">{c.timing.sttMs !== undefined ? `heard in ${secs(c.timing.sttMs)}${c.timing.stt ? ` (${c.timing.stt})` : ""} · ` : ""}done in {secs(c.timing.totalMs - (c.timing.sttMs ?? 0))}</small>}
            </p>
          </div>
        ))}
        {card && (
          <div className={`ticket ${card.side.toLowerCase()}`}>
            <div className="ticket-head">
              <span className={`tag ${card.side.toLowerCase()}`}>{card.side}</span>
              <b title={card.tradingsymbol}>{prettySymbol(card.tradingsymbol)}</b>
            </div>
            <dl>
              <div><dt>Quantity</dt><dd>{card.quantity}{card.lots !== null && <small> · {card.lots} lot{card.lots === 1 ? "" : "s"}</small>}</dd></div>
              <div><dt>Price</dt><dd>{card.orderType === "LIMIT" && card.price !== null ? inr(card.price) : card.orderType === "SL-M" ? "Stop loss" : "Market"}</dd></div>
              <div><dt>Product</dt><dd>{card.product === "MIS" ? "Intraday" : card.product === "CNC" ? "Delivery" : "Carry forward"}</dd></div>
              <div><dt>Value</dt><dd>{inr(card.value)}</dd></div>
            </dl>
            {card.reason && <p className="why">{card.reason}</p>}
            <p className="why">Placing now…</p>
          </div>
        )}
      </div>

      <div className="composer">
        <div className="statusrow">
          <div className={`status st-${state}`}><i />{LABEL[state]}{speaking && <button className="linkish" onClick={stopSpeaking}>Stop speaking</button>}{speaking && on && bargeIn && <small> · or just start talking</small>}</div>
          {draftText && (
            <div className="memory" title="What Buddy remembers about the order you're building">
              <span>{draftText}</span>
              <button aria-label="Drop this order" onClick={() => send({ type: "cancel" })}><CloseIcon /></button>
            </div>
          )}
        </div>
        {micError && <p className="hint">{micError}</p>}
        <form onSubmit={(e) => { e.preventDefault(); submit(text); }}>
          <button type="button" className={`mic ${on ? "on" : ""} st-${state}`} onClick={() => (on ? micOff() : void micOn())} aria-pressed={on} aria-label={on ? "Turn microphone off" : "Turn microphone on"}>
            {on ? <MicIcon /> : <MicOffIcon />}
          </button>
          <input value={text} onChange={(e) => setText(e.target.value)} placeholder="Type a command…" aria-label="Command" />
          <button type="submit" className="send" aria-label="Send" disabled={!text.trim()}><SendIcon /></button>
        </form>
      </div>
    </section>
  );
}
