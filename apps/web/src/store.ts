import { create } from "zustand";
import type { HealthStatus, Margins, Order, OrderCard, Position, RiskSettings, UiState } from "@buddy/shared";

export interface ChatLine { id: number; who: "trader" | "buddy"; text: string; source?: "voice" | "text" }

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
  risk: RiskSettings | null;
  riskConfigured: boolean;
  dailyLossUsed: number;
  micError: string | null;
  set: (p: Partial<BuddyState>) => void;
  addChat: (who: ChatLine["who"], text: string, source?: ChatLine["source"]) => void;
}

let nextId = 1;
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
  risk: null,
  riskConfigured: false,
  dailyLossUsed: 0,
  micError: null,
  set: (p) => set(p),
  addChat: (who, text, source) => set((s) => ({ chat: [...s.chat.slice(-200), { id: nextId++, who, text, source }] })),
}));
