import { useCallback, useLayoutEffect, useMemo, useRef, useState, type RefObject } from "react";
import Box from "@mui/material/Box";
import Button from "@mui/material/Button";
import Dialog from "@mui/material/Dialog";
import DialogContent from "@mui/material/DialogContent";
import DialogTitle from "@mui/material/DialogTitle";
import IconButton from "@mui/material/IconButton";
import Tab from "@mui/material/Tab";
import Tabs from "@mui/material/Tabs";
import CloseIcon from "@mui/icons-material/Close";
import { Responsive, WidthProvider, type Layout, type Layouts } from "react-grid-layout";
import "react-grid-layout/css/styles.css";
import { save, useBuddy } from "../store";
import { ConfirmDialog } from "../ui/ConfirmDialog";
import { WidgetFrame } from "../ui/WidgetFrame";
import { PAGES, PANELS, type PanelId } from "./panels";

const Grid = WidthProvider(Responsive);
const DEFAULT_ROWS = 17; // default page layouts are 17 rows tall

/**
 * Grid metrics derived from the screen, never hard-coded: the gap is 0.75rem of the fluid root font, and the
 * row height makes the default 17-row layouts fill the window below the grid's real top edge. A 24" and a 32"
 * monitor therefore show the same layout, each filling its own screen.
 */
function useGridMetrics(gridTop: RefObject<HTMLDivElement | null>) {
  const calc = () => {
    const rootPx = parseFloat(getComputedStyle(document.documentElement).fontSize) || 16;
    const gap = Math.round(0.75 * rootPx);
    const top = gridTop.current ? gridTop.current.getBoundingClientRect().top + window.scrollY : 8 * rootPx;
    const bottom = rootPx; // breathing room under the last row
    const row = Math.max(20, Math.floor((window.innerHeight - top - bottom - (DEFAULT_ROWS - 1) * gap) / DEFAULT_ROWS));
    return { gap, row };
  };
  const [m, setM] = useState(calc);
  useLayoutEffect(() => {
    const on = () => setM((prev) => { const next = calc(); return next.gap === prev.gap && next.row === prev.row ? prev : next; });
    on();
    window.addEventListener("resize", on);
    return () => window.removeEventListener("resize", on);
  }, []); // eslint-disable-line react-hooks/exhaustive-deps
  return m;
}
const BREAKPOINTS = { lg: 1100, md: 760, sm: 0 };
const COLS = { lg: 12, md: 12, sm: 1 };
const LAYOUT_KEY = "buddy.layout.v1";

type Saved = Record<string, Layouts>;
function loadSaved(): Saved {
  try { const v = localStorage.getItem(LAYOUT_KEY); return v ? (JSON.parse(v) as Saved) : {}; } catch { return {}; }
}

/** Default layouts for a page: the 12-column layout on lg/md, a single stacked column on phones. */
function defaults(pageId: string): Layouts {
  const page = PAGES.find((p) => p.id === pageId)!;
  const wide = page.layout.map((l) => ({ ...l, minW: PANELS[l.i].minW, minH: PANELS[l.i].minH }));
  let y = 0;
  const narrow = [...page.layout].sort((a, b) => a.y - b.y || a.x - b.x).map((l) => { const item = { i: l.i, x: 0, y, w: 1, h: Math.max(l.h, 8), minW: 1, minH: PANELS[l.i].minH }; y += item.h; return item; });
  return { lg: wide, md: wide, sm: narrow };
}

/** Saved layouts are trusted only if they contain exactly the page's panels (panel set may change between versions). */
function layoutsFor(pageId: string, saved: Saved): Layouts {
  const page = PAGES.find((p) => p.id === pageId)!;
  const want = new Set<string>(page.layout.map((l) => l.i));
  const s = saved[pageId];
  const valid = s && Object.values(s).every((ls) => ls.length === want.size && ls.every((l) => want.has(l.i)));
  return valid ? s : defaults(pageId);
}

function PanelSlot({ id, onAutoFit, onFitWindow, onViewDetails }: { id: PanelId; onAutoFit: (px: number) => void; onFitWindow: () => void; onViewDetails: () => void }) {
  const def = PANELS[id];
  const count = ("useCount" in def ? def.useCount : () => undefined)();
  const Body = def.component;
  return (
    <WidgetFrame title={def.title} count={count} fill={"fill" in def && def.fill} onAutoFit={onAutoFit} onFitWindow={onFitWindow} onViewDetails={onViewDetails}>
      <Body />
    </WidgetFrame>
  );
}

/** Page tabs over a draggable, resizable panel grid. Layout is remembered per page in this browser. */
export function Dashboard({ page, onPage }: { page: string; onPage: (id: string) => void }) {
  const gridTop = useRef<HTMLDivElement>(null);
  const { row: ROW, gap: GAP } = useGridMetrics(gridTop);
  const [saved, setSaved] = useState<Saved>(loadSaved);
  const [bp, setBp] = useState<keyof typeof COLS>("lg");
  const [fit, setFit] = useState<PanelId | null>(null);
  const [details, setDetails] = useState<PanelId | null>(null);
  const [askReset, setAskReset] = useState(false);
  const layouts = useMemo(() => layoutsFor(page, saved), [page, saved]);
  const current = PAGES.find((p) => p.id === page) ?? PAGES[0]!;

  // Publish where the grid's cell corners are, so the grille background puts its dots exactly on them.
  const setStore = useBuddy((s) => s.set);
  useLayoutEffect(() => {
    const el = gridTop.current?.nextElementSibling as HTMLElement | null;
    if (!el) return;
    const publish = () => {
      const r = el.getBoundingClientRect();
      const cols = r.width < BREAKPOINTS.md ? COLS.sm : COLS.lg;
      const pitchX = (r.width - (cols - 1) * GAP) / cols + GAP;
      setStore({ grid: { left: r.left - GAP / 2, top: r.top - GAP / 2, pitchX: cols === 1 ? 88 : pitchX, pitchY: ROW + GAP } });
    };
    publish();
    const ro = new ResizeObserver(publish);
    ro.observe(el);
    return () => ro.disconnect();
  }, [ROW, GAP, page, setStore]);

  const persist = useCallback((next: Saved) => { setSaved(next); save(LAYOUT_KEY, next); }, []);
  const onLayoutChange = (_: Layout[], all: Layouts) => persist({ ...saved, [page]: all });

  /** Auto fit: set the panel's height in rows to fit its content. */
  const autoFit = (id: PanelId, totalPx: number) => {
    const rows = Math.max(PANELS[id].minH, Math.ceil((totalPx + GAP) / (ROW + GAP)));
    const cur = layouts[bp] ?? layouts.lg ?? [];
    persist({ ...saved, [page]: { ...layouts, [bp]: cur.map((l) => (l.i === id ? { ...l, h: rows } : l)) } });
  };
  const reset = () => { const next = { ...saved }; delete next[page]; persist(next); };
  const phone = bp === "sm";

  return (
    <Box sx={{ position: "relative", zIndex: 1 }}>
      <Box sx={{ display: "flex", alignItems: "center", gap: 1, mb: 1.5, borderBottom: "1px solid", borderColor: "divider" }}>
        <Tabs value={current.id} onChange={(_, v: string) => onPage(v)} sx={{ flex: 1, minWidth: 0 }}>
          {PAGES.map((p) => <Tab key={p.id} value={p.id} label={p.label} data-tour={`tab-${p.id}`} />)}
        </Tabs>
        {!phone && <Button color="inherit" data-tour="reset-layout" onClick={() => setAskReset(true)} sx={{ flex: "none" }}>Reset layout</Button>}
      </Box>
      <div ref={gridTop} />

      <Grid
        key={current.id}
        layouts={layouts} breakpoints={BREAKPOINTS} cols={COLS} rowHeight={ROW} margin={[GAP, GAP]} containerPadding={[0, 0]}
        draggableHandle=".widget-drag" compactType="vertical" isDraggable={!phone} isResizable={!phone} resizeHandles={["n", "s", "e", "w", "ne", "nw", "se", "sw"]}
        onLayoutChange={onLayoutChange} onBreakpointChange={(b) => setBp(b as keyof typeof COLS)}
      >
        {current.layout.map((l) => (
          <div key={l.i} data-tour={`panel-${l.i}`}>
            <PanelSlot id={l.i} onAutoFit={(px) => autoFit(l.i, px)} onFitWindow={() => setFit(l.i)} onViewDetails={() => setDetails(l.i)} />
          </div>
        ))}
      </Grid>

      {/* Fit window: the panel fills the browser window until closed. */}
      <Dialog fullScreen open={fit !== null} onClose={() => setFit(null)}>
        {fit && (() => {
          const def = PANELS[fit]; const Body = def.component;
          return (
            <Box sx={{ height: "100%", p: 2, display: "flex", flexDirection: "column", gap: 1, bgcolor: "background.default" }}>
              <Box sx={{ display: "flex", justifyContent: "flex-end" }}><Button onClick={() => setFit(null)} startIcon={<CloseIcon />} color="inherit">Exit full window</Button></Box>
              <Box sx={{ flex: 1, minHeight: 0 }}><WidgetFrame title={def.title} fill={"fill" in def && def.fill}><Body /></WidgetFrame></Box>
            </Box>
          );
        })()}
      </Dialog>

      {/* View details: the panel's detailed variant (extra columns, ids, copy buttons). */}
      <Dialog open={details !== null} onClose={() => setDetails(null)} maxWidth={false} fullWidth slotProps={{ paper: { sx: { width: "min(90rem, calc(100% - 2rem))" } } }}>
        {details && (() => {
          const def = PANELS[details]; const Body = def.component;
          return (
            <>
              <DialogTitle variant="h3" sx={{ display: "flex", alignItems: "center", pr: 1 }}>
                <Box sx={{ flex: 1 }}>{def.title}</Box>
                <IconButton aria-label="Close" onClick={() => setDetails(null)}><CloseIcon /></IconButton>
              </DialogTitle>
              <DialogContent dividers sx={{ p: 0, height: "fill" in def && def.fill ? "70vh" : undefined }}><Body details /></DialogContent>
            </>
          );
        })()}
      </Dialog>

      <ConfirmDialog
        open={askReset} onClose={() => setAskReset(false)} title={`Reset the ${current.label} layout?`}
        body="Panels go back to their default size and position on this page. Other pages keep their layout."
        confirmLabel="Reset layout" onConfirm={reset}
      />
    </Box>
  );
}
