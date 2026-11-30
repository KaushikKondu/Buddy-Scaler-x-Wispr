import { useEffect, useMemo } from "react";
import Box from "@mui/material/Box";
import { Handle, Position, ReactFlow, useReactFlow, useStore, type Edge, type Node, type NodeProps } from "@xyflow/react";
import "@xyflow/react/dist/style.css";
import { TRACE_STAGES, type TraceStage, type TraceStatus } from "@buddy/shared";
import { useBuddy, type Trace } from "../../store";
import { ConsoleCard } from "../../ui/ConsoleCard";
import { Tag, type TagTone } from "../../ui/Tag";
import { fonts } from "../../theme/tokens";

type StageId = "mic" | TraceStage;
type StageData = { label: string; role: string; status: TraceStatus | "idle" | "on"; detail?: string };
type StageNode = Node<StageData, "stage">;

const ROLE: Record<StageId, [label: string, role: string]> = {
  mic: ["Mic", "voice activity"],
  speech: ["Whisper", "speech to text"],
  rules: ["Rules", "Hinglish parser"],
  claude: ["Claude", "fallback, JSON only"],
  resolver: ["Resolver", "instrument master"],
  risk: ["Risk", "deterministic limits"],
  broker: ["Broker", "paper or Kite"],
};
const TONE: Record<StageData["status"], TagTone> = { idle: "neutral", on: "accent", ok: "ok", skip: "neutral", ask: "warn", confirm: "warn", block: "error", error: "error" };
const ACCENT: Record<StageData["status"], "primary.main" | "success.main" | "warning.main" | "error.main" | "divider"> = {
  idle: "divider", on: "primary.main", ok: "success.main", skip: "divider", ask: "warning.main", confirm: "warning.main", block: "error.main", error: "error.main",
};

function StageNodeView({ data }: NodeProps<StageNode>) {
  return (
    <Box sx={{ width: `${NODE_REM}rem` }}>
      <Handle type="target" position={Position.Left} style={{ opacity: 0 }} />
      <ConsoleCard header={<Box component="span" sx={{ fontWeight: 600 }}>{data.label}</Box>} aside={<Tag tone={TONE[data.status]}>{data.status}</Tag>} accent={ACCENT[data.status]}>
        <Box sx={{ fontFamily: fonts.mono, fontSize: "0.6875rem", color: "text.secondary", whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" }} title={data.detail ?? data.role}>
          {data.detail ?? data.role}
        </Box>
      </ConsoleCard>
      <Handle type="source" position={Position.Right} style={{ opacity: 0 }} />
    </Box>
  );
}
const nodeTypes = { stage: StageNodeView };
const NODE_REM = 11;
/** Node spacing in flow units, from the rem-based node width so nodes never overlap as the root font grows. */
const rootPx = () => parseFloat(getComputedStyle(document.documentElement).fontSize) || 16;

/** Re-fit the diagram whenever the panel is resized (React Flow only fits on first render). */
function RefitOnResize() {
  const { fitView } = useReactFlow();
  const w = useStore((s) => s.width);
  const h = useStore((s) => s.height);
  useEffect(() => { if (w && h) void fitView({ padding: 0.15 }); }, [w, h, fitView]);
  return null;
}

/** Index of the furthest stage the latest command reached (-1 if none). */
function reached(trace: Trace) {
  return TRACE_STAGES.reduce((acc, s, i) => (trace[s] && trace[s]!.status !== "skip" ? i : acc), -1);
}

/** Live pipeline for the latest command: each node shows what that stage decided. Read-only. */
export function PipelinePanel() {
  const { trace, micOn, health } = useBuddy();
  const ids: StageId[] = ["mic", ...TRACE_STAGES];
  const last = reached(trace);

  const nodes = useMemo<StageNode[]>(() => ids.map((id, i) => {
    const t = id === "mic" ? undefined : trace[id];
    const [label, role] = ROLE[id];
    // Claude only runs when the rules fail: if a later stage was reached without it, say so instead of "idle".
    const bypassed = id === "claude" && !t && last >= TRACE_STAGES.indexOf("resolver");
    const status: StageData["status"] = id === "mic" ? (micOn ? "on" : "idle") : bypassed ? "skip" : t?.status ?? "idle";
    const broker = id === "broker" ? (health?.mode === "LIVE" ? "Kite (live)" : "Paper") : label;
    const w = NODE_REM * rootPx();
    return { id, type: "stage", position: { x: i * w * 1.18, y: i % 2 ? w * 0.22 : 0 }, data: { label: broker, role, status, detail: bypassed ? "not needed" : t?.detail } };
  }), [trace, micOn, health?.mode, last]); // eslint-disable-line react-hooks/exhaustive-deps

  const edges = useMemo<Edge[]>(() => ids.slice(1).map((id, i) => {
    const active = i <= last; // edge into stage i (0 = speech)
    return { id: `${ids[i]}-${id}`, source: ids[i]!, target: id, animated: active && i === last, style: { strokeWidth: active ? 1.75 : 1, stroke: active ? "var(--mui-palette-primary-main)" : "var(--mui-palette-divider)" } };
  }), [last]); // eslint-disable-line react-hooks/exhaustive-deps

  return (
    <Box sx={{ height: "100%", minHeight: "10rem", "& .react-flow__attribution": { display: "none" } }}>
      <ReactFlow
        nodes={nodes} edges={edges} nodeTypes={nodeTypes} fitView fitViewOptions={{ padding: 0.15 }}
        colorMode="dark"
        nodesDraggable={false} nodesConnectable={false} elementsSelectable={false} panOnDrag zoomOnScroll={false} zoomOnDoubleClick={false}
        proOptions={{ hideAttribution: true }} style={{ background: "transparent" }}
      >
        <RefitOnResize />
      </ReactFlow>
    </Box>
  );
}

/** "4 of 6 stages" reached by the latest command. */
export function usePipelineCount() {
  const trace = useBuddy((s) => s.trace);
  const n = TRACE_STAGES.filter((s) => trace[s]).length;
  return n ? `${n} of ${TRACE_STAGES.length} stages` : "waiting for a command";
}
