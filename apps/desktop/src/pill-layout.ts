// Where the floating pill goes. Pure, so it can be tested without Electron.
type Rect = { x: number; y: number; width: number; height: number };

/** Bottom-centre of the work area, 24 px above its bottom edge; a saved spot is kept only if it is still on screen. */
export function pillBounds(work: Rect, size: { width: number; height: number }, saved?: { x: number; y: number }): Rect {
  const inside = saved !== undefined
    && saved.x >= work.x && saved.y >= work.y
    && saved.x + size.width <= work.x + work.width && saved.y + size.height <= work.y + work.height;
  if (inside) return { x: saved.x, y: saved.y, ...size };
  return { x: Math.round(work.x + (work.width - size.width) / 2), y: work.y + work.height - size.height - 24, ...size };
}
