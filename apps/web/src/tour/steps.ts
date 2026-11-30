import type { useBuddy } from "../store";

type State = ReturnType<typeof useBuddy.getState>;

export interface TourStep {
  id: string;
  /** `data-tour` value of the element to highlight; none centres the card. */
  target?: string;
  /** Dashboard page the target lives on. */
  page?: "trade" | "risk";
  title: string;
  body: string;
  /** Waiting steps: the tour moves on only when this becomes true. `baseline` is captured when the step opens. */
  waitFor?: (s: State, baseline: Baseline) => boolean;
  /** What the trader should do, shown while waiting. */
  waitHint?: string;
  /** Skip the step entirely when this is already true on entry. */
  skipIf?: (s: State) => boolean;
  /** In LIVE mode, explain instead of asking for an action (the tour never invites a real-money order). */
  liveBody?: string;
}

export interface Baseline { orders: number }

/**
 * The onboarding tour, in order. Copy follows PRODUCT.md: Buddy never acts on its own, Paper vs Live is
 * always obvious, replies are English, and everything works without the mic. The tour itself never sends
 * a command or places an order; waiting steps only watch for what the trader does.
 */
export const TOUR: TourStep[] = [
  {
    id: "welcome",
    title: "Meet Buddy",
    body: "Buddy is a trading terminal you talk to. Say what you want, in English or Hinglish, and Buddy finds the instrument, checks your risk limits and places the order. It never trades on its own. Every order starts with your words.",
  },
  {
    id: "mode",
    target: "mode",
    title: "Paper or live, always visible",
    body: "This tag shows where orders go. Paper is the default: simulated fills, no real money. Live needs your Zerodha login, a matching static IP and a typed \"GO LIVE\" in Settings. It can never be switched on by voice.",
  },
  {
    id: "limits",
    target: "demo-limits",
    page: "trade",
    title: "Set your risk limits first",
    body: "Orders stay blocked until limits exist. Every order is checked against them by plain code, never by AI, and a breach is blocked outright.",
    waitHint: "Click \"Use demo limits\" to continue. You can set your own later on the Risk page.",
    waitFor: (s) => s.riskConfigured,
    skipIf: (s) => s.riskConfigured,
  },
  {
    id: "mic",
    target: "mic",
    page: "trade",
    title: "The mic is a toggle",
    body: "Click once to start listening; it stays on while you talk to Buddy and stops when you click again. Buddy doesn't listen while it is speaking, so it never hears itself.",
  },
  {
    id: "composer",
    target: "composer",
    page: "trade",
    title: "Typing works the same",
    body: "No mic, or a noisy room? Type here instead. Everything you can say, you can type.",
  },
  {
    id: "first-order",
    target: "composer",
    page: "trade",
    title: "Place your first paper order",
    body: "Try \"Nifty 24000 CE 2 lots le lo\". When you don't say otherwise Buddy uses intraday, market, the nearest expiry and 1 lot, and an order inside your limits goes straight out.",
    waitHint: "Say it with the mic on, or type it and press Enter.",
    waitFor: (s, b) => s.orders.length > b.orders,
    liveBody: "You are in LIVE mode, so the tour won't ask you to place an order. Commands work the same way: say or type the order, for example \"Nifty 24000 CE 2 lots le lo\".",
  },
  {
    id: "dial",
    target: "dial",
    page: "trade",
    title: "The dial and the eye",
    body: "While you speak, the dial draws the pitch of your voice; while Buddy thinks the needle sweeps, and while it answers the caption shows what it said. The eye beside it reads today's P&L, glowing green when you're up and red when you're down, and the background follows it.",
  },
  {
    id: "book",
    target: "panel-positions",
    page: "trade",
    title: "Positions, orders and P&L",
    body: "These come straight from the broker. Keep talking to manage them: \"make that 1 lot\", \"SL cost pe kar do\", \"aadha nikal do\", \"square off all\", \"aaj ka P&L kitna hua?\".",
  },
  {
    id: "layout",
    target: "panel-pnl",
    page: "trade",
    title: "Arrange your screen",
    body: "Drag a panel by its title. Resize it from any edge or corner. The ··· menu fits a panel to its content, fills the window or shows more detail. Reset layout puts everything back.",
  },
  {
    id: "risk-limits",
    target: "panel-risk-limits",
    page: "risk",
    title: "Set your own risk limits",
    body: "Replace the demo limits with yours, then Save limits. Maximum order value, quantity and lots cap each order; maximum loss per trade caps a stop loss; the daily loss limit stops new orders once today's loss reaches it; open positions and margin utilisation cap your exposure. Restricted symbols are never traded. Shorting stays off unless you tick it. You can also change a limit by voice, e.g. \"set max order value to 2 lakh\"; raising one asks you to confirm.",
  },
  {
    id: "risk",
    target: "kill-switch",
    page: "risk",
    title: "The kill switch",
    body: "Stop trading here, or just say \"Buddy, stop trading\", and no new order goes out until you resume. Open positions and orders are not touched.",
  },
  {
    id: "done",
    page: "trade",
    title: "You're set",
    body: "That's everything. Open this tour again any time from the ? button at the top, or from Settings.",
  },
];
