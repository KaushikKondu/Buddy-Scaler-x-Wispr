import Box from "@mui/material/Box";
import Table from "@mui/material/Table";
import TableBody from "@mui/material/TableBody";
import TableCell from "@mui/material/TableCell";
import TableHead from "@mui/material/TableHead";
import TableRow from "@mui/material/TableRow";
import Typography from "@mui/material/Typography";
import type { Order, OrderStatus } from "@buddy/shared";
import { useBuddy } from "../../store";
import { inr, prettySymbol, signed } from "../../format";
import { EntityText } from "../../ui/EntityText";
import { Tag, type TagTone } from "../../ui/Tag";
import { pnlColor } from "../context";
import { fonts } from "../../theme/tokens";
import { openFirst } from "../positions-order";

const STATUS: Record<OrderStatus, [string, TagTone]> = {
  COMPLETE: ["Filled", "ok"], OPEN: ["Open", "info"], PARTIAL: ["Partial", "warn"], TRIGGER_PENDING: ["Trigger pending", "accent"],
  REJECTED: ["Rejected", "error"], CANCELLED: ["Cancelled", "neutral"], SUBMITTED: ["Submitted", "neutral"],
};
const WORKING: OrderStatus[] = ["OPEN", "PARTIAL", "TRIGGER_PENDING", "SUBMITTED"];
const num = { fontFamily: fonts.mono, textAlign: "right" as const, whiteSpace: "nowrap" as const };
const product = (p: string) => (p === "MIS" ? "Intraday" : p === "CNC" ? "Delivery" : "Carry");

function Empty({ children }: { children: string }) {
  return <Typography color="text.secondary" variant="body2" sx={{ p: 2, textAlign: "center" }}>{children}</Typography>;
}

/** "3 open · 1 closed" */
export function usePositionCount() {
  const positions = useBuddy((s) => s.positions);
  const open = positions.filter((p) => p.quantity !== 0).length;
  const closed = positions.length - open;
  return `${open} open${closed ? ` · ${closed} closed` : ""}`;
}
/** "12 orders · 2 working" */
export function useOrderCount() {
  const orders = useBuddy((s) => s.orders);
  const working = orders.filter((o) => WORKING.includes(o.status)).length;
  return `${orders.length} order${orders.length === 1 ? "" : "s"} · ${working} working`;
}

/** Positions: side, quantity, average, LTP, P&L, SL, target. `details` adds raw symbol, exchange and product. */
export function PositionsPanel({ details }: { details?: boolean }) {
  const positions = useBuddy((s) => s.positions);
  if (positions.length === 0) return <Empty>No positions yet. Your trades will show up here.</Empty>;
  return (
    <Table size="small" stickyHeader>
      <TableHead>
        <TableRow>
          <TableCell>Instrument</TableCell><TableCell align="right">Qty</TableCell><TableCell align="right">Avg</TableCell><TableCell align="right">LTP</TableCell>
          <TableCell align="right">P&amp;L</TableCell><TableCell align="right">SL</TableCell>
          {details && <><TableCell align="right">Target</TableCell><TableCell>Product</TableCell><TableCell align="right">Realised</TableCell></>}
        </TableRow>
      </TableHead>
      <TableBody>
        {openFirst(positions).map((p) => {
          const total = p.realised + p.unrealised;
          const [name, meta] = prettySymbol(p.tradingsymbol).split(" · ");
          return (
            <TableRow key={`${p.tradingsymbol}:${p.product}`} sx={{ opacity: p.quantity === 0 ? 0.55 : 1 }}>
              <TableCell sx={{ maxWidth: "40cqi" }}>
                <Box sx={{ display: "flex", alignItems: "center", gap: 0.75, minWidth: 0 }}>
                  {p.quantity !== 0 && <Tag tone={p.quantity > 0 ? "buy" : "sell"}>{p.quantity > 0 ? "Long" : "Short"}</Tag>}
                  <EntityText value={p.tradingsymbol} label={`${name}${meta ? ` · ${meta}` : ""}`} copy={details} />
                </Box>
                {details && <Typography variant="caption" color="text.secondary" sx={{ fontFamily: fonts.mono }}>{p.exchange}</Typography>}
              </TableCell>
              <TableCell sx={num}>{p.quantity}</TableCell>
              <TableCell sx={num}>{inr(p.averagePrice)}</TableCell>
              <TableCell sx={num}>{inr(p.ltp)}</TableCell>
              <TableCell sx={{ ...num, color: pnlColor(total), fontWeight: 600 }}>{signed(total)}</TableCell>
              <TableCell sx={num}>{p.stopLoss !== null ? inr(p.stopLoss) : "—"}</TableCell>
              {details && <><TableCell sx={num}>{p.target !== null ? inr(p.target) : "—"}</TableCell><TableCell>{product(p.product)}</TableCell><TableCell sx={{ ...num, color: pnlColor(p.realised) }}>{signed(p.realised)}</TableCell></>}
            </TableRow>
          );
        })}
      </TableBody>
    </Table>
  );
}

const orderPrice = (o: Order) => (o.averagePrice ? inr(o.averagePrice) : o.price ? inr(o.price) : o.triggerPrice ? inr(o.triggerPrice) : "—");

/** Orders with real broker status, "filled of quantity". `details` adds order id, tag, type and message. */
export function OrdersPanel({ details }: { details?: boolean }) {
  const orders = useBuddy((s) => s.orders);
  if (orders.length === 0) return <Empty>No orders yet.</Empty>;
  return (
    <Table size="small" stickyHeader>
      <TableHead>
        <TableRow>
          <TableCell>Time</TableCell><TableCell>Instrument</TableCell><TableCell align="right">Filled</TableCell><TableCell align="right">Price</TableCell><TableCell>Status</TableCell>
          {details && <><TableCell>Type</TableCell><TableCell>Order id</TableCell><TableCell>Tag</TableCell><TableCell>Message</TableCell></>}
        </TableRow>
      </TableHead>
      <TableBody>
        {orders.map((o) => {
          const [label, tone] = STATUS[o.status] ?? [o.status, "neutral"];
          return (
            <TableRow key={o.id}>
              <TableCell sx={{ fontFamily: fonts.mono, color: "text.secondary", whiteSpace: "nowrap" }}>
                {new Date(o.timestamp).toLocaleTimeString("en-IN", { hour: "2-digit", minute: "2-digit", second: details ? "2-digit" : undefined })}
              </TableCell>
              <TableCell sx={{ maxWidth: "45cqi" }}>
                <Box sx={{ display: "flex", alignItems: "center", gap: 0.75, minWidth: 0 }}>
                  <Tag tone={o.side === "BUY" ? "buy" : "sell"}>{o.side}</Tag>
                  <EntityText value={o.tradingsymbol} label={prettySymbol(o.tradingsymbol)} copy={details} />
                </Box>
              </TableCell>
              <TableCell sx={num}>{o.filledQuantity}/{o.quantity}</TableCell>
              <TableCell sx={num}>{orderPrice(o)}</TableCell>
              <TableCell><Tag tone={tone} title={o.statusMessage}>{label}</Tag></TableCell>
              {details && <>
                <TableCell sx={{ fontFamily: fonts.mono, whiteSpace: "nowrap" }}>{o.orderType} · {product(o.product)}</TableCell>
                <TableCell><EntityText value={o.id} copy muted /></TableCell>
                <TableCell><EntityText value={o.tag || "—"} muted /></TableCell>
                <TableCell sx={{ color: "text.secondary", minWidth: "10rem" }}>{o.statusMessage ?? "—"}</TableCell>
              </>}
            </TableRow>
          );
        })}
      </TableBody>
    </Table>
  );
}
