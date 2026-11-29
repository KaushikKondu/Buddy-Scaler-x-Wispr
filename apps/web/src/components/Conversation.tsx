import { useEffect, useRef, useState } from "react";
import type { UiState } from "@buddy/shared";
import { useBuddy } from "../store";
import { micOff, micOn } from "../audio";
import { send } from "../socket";
import { inr } from "../format";

const STATE_LABEL: Record<UiState, string> = {
  idle: "Mic off", listening: "Listening…", processing: "Processing…", responding: "Responding", clarification: "Needs your answer",
  executing: "Placing order…", completed: "Done", error: "Needs attention",
};

const EXAMPLES = ["Reliance ke 10 quantity buy karo", "Nifty ka 24000 CE ke 2 lots le lo", "Make that 1 lot instead", "Mera stop loss cost pe move kar do", "Aaj ka P&L kitna hua?"];

export function Conversation() {
  const { chat, uiState, micOn: on, micError, card, speaking } = useBuddy();
  const [text, setText] = useState("");
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => { const el = box.current; if (el) el.scrollTo({ top: el.scrollHeight, behavior: "smooth" }); }, [chat.length]);
  const state: UiState = speaking ? "responding" : uiState;

  const submit = (t: string) => { const v = t.trim(); if (!v) return; send({ type: "text", text: v }); setText(""); };

  return (
    <section className="panel conversation">
      <div className="convhead">
        <button className={`mic ${on ? "on" : ""} st-${state}`} onClick={() => (on ? micOff() : void micOn())} aria-pressed={on}>
          <span className="micicon">{on ? "■" : "🎙"}</span>
          <span>{on ? "Mic ON" : "Mic OFF"}</span>
        </button>
        <div className={`statepill st-${state}`}>{STATE_LABEL[state]}</div>
      </div>
      {micError && <div className="notice">{micError}</div>}
      <div className="chat" ref={box}>
        {chat.length === 0 && (
          <div className="empty">
            <p>Turn the mic on and talk to Buddy in English or Hinglish, or type below. Try:</p>
            <div className="chips">{EXAMPLES.map((e) => <button key={e} className="chip" onClick={() => submit(e)}>{e}</button>)}</div>
          </div>
        )}
        {chat.map((c) => (
          <div key={c.id} className={`bubble ${c.who}`}>
            <span className="who">{c.who === "trader" ? (c.source === "voice" ? "You (voice)" : "You") : "Buddy"}</span>
            {c.text}
          </div>
        ))}
      </div>
      {card && (
        <div className={`ordercard ${card.side === "BUY" ? "buy" : "sell"}`}>
          <div className="cardtop"><b>{card.side}</b> {card.tradingsymbol}</div>
          <div className="cardgrid">
            <span>Quantity</span><b>{card.quantity}{card.lots !== null ? ` (${card.lots} lot${card.lots === 1 ? "" : "s"})` : ""}</b>
            <span>Type</span><b>{card.orderType}{card.price !== null ? ` @ ${inr(card.price)}` : ""}</b>
            <span>Product</span><b>{card.product}</b>
            <span>Value</span><b>{inr(card.value)}</b>
          </div>
          {card.reason && <p className="reason">{card.reason}</p>}
          {card.needsConfirm && (
            <div className="cardbtns">
              <button className="confirm" onClick={() => send({ type: "confirm" })}>Confirm</button>
              <button className="ghost" onClick={() => send({ type: "cancel" })}>Cancel</button>
            </div>
          )}
        </div>
      )}
      <form className="textin" onSubmit={(e) => { e.preventDefault(); submit(text); }}>
        <input value={text} onChange={(e) => setText(e.target.value)} placeholder="Type a command, e.g. buy 2 lots nifty 24000 CE" aria-label="Command" />
        <button type="submit">Send</button>
      </form>
    </section>
  );
}
