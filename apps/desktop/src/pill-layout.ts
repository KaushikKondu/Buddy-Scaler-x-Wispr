// Where the floating pill goes. Pure, so it can be tested without Electron.
import type { PillPosition } from "@buddy/shared";

type Rect = { x: number; y: number; width: number; height: number };
type Size = { width: number; height: number };

/** The pill's gap from the screen edge it sits on. */
const MARGIN = 24;

/** The centre of the chosen side of the work area, 24 px in from that edge. */
export function pillBounds(work: Rect, size: Size, side: PillPosition = "bottom"): Rect {
  const cx = Math.round(work.x + (work.width - size.width) / 2);
  const cy = Math.round(work.y + (work.height - size.height) / 2);
  switch (side) {
    case "top": return { x: cx, y: work.y + MARGIN, ...size };
    case "left": return { x: work.x + MARGIN, y: cy, ...size };
    case "right": return { x: work.x + work.width - size.width - MARGIN, y: cy, ...size };
    default: return { x: cx, y: work.y + work.height - size.height - MARGIN, ...size };
  }
}

/** New bounds of the given size that keep the pill against its edge: it grows away from that edge, staying centred. */
export function resizeAnchored(cur: Rect, size: Size, side: PillPosition = "bottom"): Rect {
  const cx = cur.x + cur.width / 2, cy = cur.y + cur.height / 2;
  switch (side) {
    case "top": return { x: Math.round(cx - size.width / 2), y: cur.y, ...size };
    case "left": return { x: cur.x, y: Math.round(cy - size.height / 2), ...size };
    case "right": return { x: cur.x + cur.width - size.width, y: Math.round(cy - size.height / 2), ...size };
    default: return { x: Math.round(cx - size.width / 2), y: cur.y + cur.height - size.height, ...size };
  }
}
