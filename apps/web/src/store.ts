import { create } from "zustand";
import type { AccountState, HealthStatus, Margins, Order, OrderCard, Position, RiskSettings, Timing, TraceStage, TraceStatus, UiState } from "@buddy/shared";

export type Trace = Partial<Record<TraceStage, { status: TraceStatus; detail?: string; at: number }>>;

export interface ChatLine { id: number; who: "trader" | "buddy"; text: string; source?: "voice" | "text"; at: number; timing?: Timing }

/** Where the dashboard grid sits on screen, so the grille background can put its dots on the grid's cell corners. */
export interface GridGeometry { left: number; top: number; pitchX: number; pitchY: number }

/** How long a silence ends what you're saying. Longer waits out mid-sentence pauses; shorter answers faster. */
export type PausePref = "patient" | "normal" | "fast";
export const PAUSE: Record<PausePref, { label: string; frames: number }> = {
  normal: { label: "Normal · 1 s", frames: 31 }, // 31 x 32 ms Silero v5 frames
  fast: { label: "Fast · 0.8 s (like the desktop app)", frames: 25 },
  patient: { label: "Patient · 2 s", frames: 63 },
};

interface BuddyState {
  connected: boolean;
  uiState: UiState;
  micOn: boolean;
  speaking: boolean;
  chat: ChatLine[];
  card: OrderCard | null;
  positions: Position[];
  orders: Order[];
  pnl: { realised: number; unrealised: number; total: number; margins: Margins };
  health: HealthStatus | null;
  /** The signed-in Buddy account; "disabled" when this Buddy has no accounts service (single local user). */
  account: AccountState | null;
  risk: RiskSettings | null;
  riskConfigured: boolean;
  dailyLossUsed: number;
  micError: string | null;
  /** Working memory from the server: the order being built and what is missing. */
  draftText: string | null;
  voiceURI: string | null;
  /** Interrupt Buddy by speaking: auto = only when headphones are connected (speakers would make Buddy hear itself). */
  bargeInPref: "auto" | "on" | "off";
  pausePref: PausePref;
  headphones: boolean;
  /** Pipeline stages reached by the latest command (Flow diagram). Cleared on each new transcript. */
  trace: Trace;
  /** When prices/P&L and health last arrived, for the freshness meters. */
  lastDataAt: number | null;
  lastHealthAt: number | null;
  killSwitch: boolean;
  /** Speaker-grille background (per-browser preference; on by default, static under reduced motion). */
  background: boolean;
  grid: GridGeometry | null;
  /** Onboarding tour: open state and current step index. */
  tourOpen: boolean;
  tourStep: number;
  set: (p: Partial<BuddyState>) => void;
  addChat: (who: ChatLine["who"], text: string, source?: ChatLine["source"], timing?: Timing) => void;
}

let nextId = 1;
// Voice settings are a per-browser convenience; storage may be unavailable (sandboxed previews), so it's optional.
function load<T>(key: string, fallback: T): T {
  try { const v = localStorage.getItem(key); return v === null ? fallback : (JSON.parse(v) as T); } catch { return fallback; }
}
export function save(key: string, value: unknown) { try { localStorage.setItem(key, JSON.stringify(value)); } catch { /* ignore */ } }

export const useBuddy = create<BuddyState>((set) => ({
  connected: false,
  uiState: "idle",
  micOn: false,
  speaking: false,
  chat: [],
  card: null,
  positions: [],
  orders: [],
  pnl: { realised: 0, unrealised: 0, total: 0, margins: { available: 0, used: 0 } },
  health: null,
  account: null,
  risk: null,
  riskConfigured: false,
  dailyLossUsed: 0,
  micError: null,
  draftText: null,
  voiceURI: load<string | null>("buddy.voice", null),
  bargeInPref: load<"auto" | "on" | "off">("buddy.bargeInPref", "auto"),
  pausePref: load<PausePref>("buddy.pausePref", "normal"),
  headphones: false,
  trace: {},
  lastDataAt: null,
  lastHealthAt: null,
  killSwitch: false,
  background: load<boolean>("buddy.grille", true),
  grid: null,
  tourOpen: false,
  tourStep: 0,
  set: (p) => set(p),
  addChat: (who, text, source, timing) => set((s) => ({ chat: [...s.chat.slice(-200), { id: nextId++, who, text, source, at: Date.now(), timing }] })),
}));

/** Whether speaking over Buddy should interrupt it right now. */
export function bargeInActive(): boolean {
  const s = useBuddy.getState();
  return s.bargeInPref === "on" || (s.bargeInPref === "auto" && s.headphones);
}
