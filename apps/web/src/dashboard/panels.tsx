import type { ComponentType } from "react";
import type { Layout } from "react-grid-layout";
import { AssistantPanel } from "./panels/AssistantPanel";
import { OrdersPanel, PositionsPanel, useOrderCount, usePositionCount } from "./panels/BookPanels";
import { DailyLossPanel, PnlPanel } from "./panels/MoneyPanels";
import { PipelinePanel, usePipelineCount } from "./panels/PipelinePanel";
import { HealthPanel, RISK_FIELD_COUNT, RiskForm, useHealthCount } from "./panels/RiskPanels";
import { useBuddy } from "../store";

export interface PanelDef {
  title: string;
  component: ComponentType<{ details?: boolean }>;
  /** Hook returning the explicit status count shown in the header, e.g. "3 open". */
  useCount?: () => string;
  /** Stretches to the frame (no Auto fit). */
  fill?: boolean;
  minW: number;
  minH: number;
}

const useRiskCount = () => (useBuddy((s) => s.riskConfigured) ? `${RISK_FIELD_COUNT} limits set` : "not set");
const useConversationCount = () => {
  const n = useBuddy((s) => s.chat.length);
  return `${n} message${n === 1 ? "" : "s"}`;
};

export const PANELS = {
  assistant: { title: "Conversation", component: AssistantPanel, useCount: useConversationCount, fill: true, minW: 4, minH: 9 },
  pnl: { title: "P&L and margin", component: PnlPanel, minW: 3, minH: 4 },
  positions: { title: "Positions", component: PositionsPanel, useCount: usePositionCount, minW: 3, minH: 4 },
  orders: { title: "Orders", component: OrdersPanel, useCount: useOrderCount, minW: 3, minH: 4 },
  pipeline: { title: "Command pipeline", component: PipelinePanel, useCount: usePipelineCount, fill: true, minW: 4, minH: 5 },
  "risk-limits": { title: "Risk limits", component: RiskForm, useCount: useRiskCount, minW: 4, minH: 8 },
  "daily-loss": { title: "Daily loss", component: DailyLossPanel, minW: 3, minH: 3 },
  health: { title: "Connections", component: HealthPanel, useCount: useHealthCount, minW: 3, minH: 8 },
} satisfies Record<string, PanelDef>;

export type PanelId = keyof typeof PANELS;

export interface PageDef { id: string; label: string; layout: Array<Omit<Layout, "i"> & { i: PanelId }> }

/** Default layouts on a 12-column grid. Traders can drag and resize; "Reset layout" restores these. */
export const PAGES: PageDef[] = [
  {
    id: "trade", label: "Trade", layout: [
      { i: "assistant", x: 0, y: 0, w: 7, h: 17 },
      { i: "pnl", x: 7, y: 0, w: 5, h: 7 },
      { i: "positions", x: 7, y: 7, w: 5, h: 5 },
      { i: "orders", x: 7, y: 12, w: 5, h: 5 },
    ],
  },
  {
    id: "flow", label: "Flow", layout: [
      { i: "pipeline", x: 0, y: 0, w: 12, h: 6 },
      { i: "assistant", x: 0, y: 6, w: 12, h: 11 },
    ],
  },
  {
    id: "risk", label: "Risk", layout: [
      { i: "risk-limits", x: 0, y: 0, w: 7, h: 12 },
      { i: "daily-loss", x: 7, y: 0, w: 5, h: 4 },
      { i: "health", x: 7, y: 4, w: 5, h: 11 },
    ],
  },
];
