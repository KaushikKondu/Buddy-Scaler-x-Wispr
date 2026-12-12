// Where the floating pill goes. Pure, so it can be tested without Electron.
import type { PillPosition } from "@buddy/shared";

type Rect = { x: number; y: number; width: number; height: number };
type Size = { width: number; height: number };

/** The pill's gap from the screen edge: on the left and right it hugs the edge, standing upright, like Wispr Flow. */
const MARGIN = 24;
const SIDE_MARGIN = 8;

/** The centre of the chosen side of the work area, in from that edge (24 px top and bottom, 8 px left and right). */
export function pillBounds(work: Rect, size: Size, side: PillPosition = "bottom"): Rect {
  const cx = Math.round(work.x + (work.width - size.width) / 2);
  const cy = Math.round(work.y + (work.height - size.height) / 2);
  switch (side) {
    case "top": return { x: cx, y: work.y + MARGIN, ...size };
    case "left": return { x: work.x + SIDE_MARGIN, y: cy, ...size };
    case "right": return { x: work.x + work.width - size.width - SIDE_MARGIN, y: cy, ...size };
    default: return { x: cx, y: work.y + work.height - size.height - MARGIN, ...size };
  }
}

/**
 * Where the pill window must be: centred on its side at its (new) size. Null when it is already there, so keeping it
 * pinned (macOS Stage Manager pushes windows out of its strip on the left) never fights itself.
 */
export function repin(cur: Rect, work: Rect, side: PillPosition, size: Size = { width: cur.width, height: cur.height }): Rect | null {
  const want = pillBounds(work, size, side);
  return want.x === cur.x && want.y === cur.y && want.width === cur.width && want.height === cur.height ? null : want;
}
