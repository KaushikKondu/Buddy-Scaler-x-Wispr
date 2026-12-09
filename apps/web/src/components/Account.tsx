// Accounts inside the terminal: Settings → Account (password, log out, paper reset, delete) and the generic broker
// connections list (also shown once after sign-up). Getting in lives in auth/AuthScreen.tsx.
import { useEffect, useState } from "react";
import Alert from "@mui/material/Alert";
import Box from "@mui/material/Box";
import Button from "@mui/material/Button";
import Dialog from "@mui/material/Dialog";
import DialogActions from "@mui/material/DialogActions";
import DialogContent from "@mui/material/DialogContent";
import DialogTitle from "@mui/material/DialogTitle";
import Divider from "@mui/material/Divider";
import TextField from "@mui/material/TextField";
import Typography from "@mui/material/Typography";
import type { AccountState } from "@buddy/shared";
import { useBuddy } from "../store";
import { api, openKiteLogin } from "../format";
import { ConfirmDialog } from "../ui/ConfirmDialog";
import { EntityText } from "../ui/EntityText";
import { Tag } from "../ui/Tag";

type Msg = { ok: boolean; text: string } | null;

async function accountCall(path: string, body: unknown = {}): Promise<AccountState> {
  const s = await api<AccountState>(path, body);
  if (s && typeof s === "object" && "status" in s) useBuddy.getState().set({ account: s });
  return s;
}

/** Change password while signed in: the current one, then the new one. Other devices are logged out. */
function ChangePassword({ open, onClose, onDone }: { open: boolean; onClose: () => void; onDone: (m: Msg) => void }) {
  const [current, setCurrent] = useState("");
  const [next, setNext] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const close = () => { setCurrent(""); setNext(""); setError(null); onClose(); };
  const save = async (e: React.FormEvent) => {
    e.preventDefault();
    if (next.length < 10) { setError("Your new password needs at least 10 characters."); return; }
    setBusy(true); setError(null);
    try { await api("/api/account/password", { current, next }); close(); onDone({ ok: true, text: "Password changed. Other devices have been logged out." }); }
    catch (err) { setError((err as Error).message); }
    finally { setBusy(false); }
  };
  return (
    <Dialog open={open} onClose={close} maxWidth={false} fullWidth slotProps={{ paper: { sx: { width: "min(28rem, calc(100% - 2rem))" } } }}>
      <Box component="form" onSubmit={(e) => void save(e)}>
        <DialogTitle variant="h3">Change password</DialogTitle>
        <DialogContent sx={{ display: "flex", flexDirection: "column", gap: 2, pt: "0.5rem !important" }}>
          <TextField label="Current password" type="password" value={current} onChange={(e) => setCurrent(e.target.value)} autoComplete="current-password" required autoFocus size="medium" />
          <TextField label="New password" type="password" value={next} onChange={(e) => setNext(e.target.value)} autoComplete="new-password" helperText="At least 10 characters" required size="medium" />
          {error && <Alert severity="error" variant="outlined">{error}</Alert>}
        </DialogContent>
        <DialogActions>
          <Button onClick={close} variant="text">Cancel</Button>
          <Button type="submit" variant="contained" disabled={busy}>{busy ? "Saving…" : "Change password"}</Button>
        </DialogActions>
      </Box>
    </Dialog>
  );
}

/** Settings → Account. */
export function AccountTab({ onClose }: { onClose: () => void }) {
  const account = useBuddy((s) => s.account);
  const [ask, setAsk] = useState<null | "reset" | "delete" | "password">(null);
  const [confirm, setConfirm] = useState("");
  const [msg, setMsg] = useState<Msg>(null);
  if (account?.status !== "signed_in") return <Typography color="text.secondary">Accounts aren't set up on this Buddy. Everything is kept on this computer.</Typography>;
  const u = account.user;
  const run = (fn: () => Promise<unknown>, ok: string) => () => void fn().then(() => setMsg({ ok: true, text: ok })).catch((e: Error) => setMsg({ ok: false, text: e.message }));
  return (
    <Box sx={{ display: "flex", flexDirection: "column", gap: 2 }}>
      <Box sx={{ display: "grid", gridTemplateColumns: "max-content 1fr", gap: 1, alignItems: "center" }}>
        <Typography color="text.secondary">Username</Typography><EntityText value={u.username ?? "—"} />
        <Typography color="text.secondary">Email</Typography>
        <EntityText value={u.email} />
      </Box>
      <Box sx={{ display: "flex", gap: 1, flexWrap: "wrap" }}>
        <Button variant="tonal" onClick={() => setAsk("password")}>Change password</Button>
        <Button variant="outlined" onClick={() => { onClose(); void accountCall("/api/account/logout"); }}>Log out</Button>
      </Box>
      <Divider />
      <Typography variant="subtitle2">Paper trading</Typography>
      <Typography variant="body2" color="text.secondary">Your paper orders and positions are saved to your account. Resetting deletes them and starts again with ₹10,00,000.</Typography>
      <Box><Button variant="outlined" color="error" onClick={() => setAsk("reset")}>Reset paper account</Button></Box>
      <Divider />
      <Typography variant="subtitle2">Delete account</Typography>
      <Typography variant="body2" color="text.secondary">Deletes your account, settings, paper trades, broker logins and history. This can't be undone.</Typography>
      <Box sx={{ display: "flex", gap: 1, alignItems: "center", flexWrap: "wrap" }}>
        <TextField size="small" label="Type DELETE" value={confirm} onChange={(e) => setConfirm(e.target.value)} />
        <Button variant="contained" color="error" disabled={confirm !== "DELETE"} onClick={() => setAsk("delete")}>Delete account</Button>
      </Box>
      {msg && <Alert severity={msg.ok ? "success" : "error"} variant="outlined">{msg.text}</Alert>}
      <ChangePassword open={ask === "password"} onClose={() => setAsk(null)} onDone={setMsg} />
      <ConfirmDialog open={ask === "reset"} onClose={() => setAsk(null)} title="Reset paper account?" tone="error" confirmLabel="Reset paper account"
        body="All paper orders and positions are deleted from your account. Live trades in Zerodha are not affected."
        onConfirm={run(() => api("/api/account/paper/reset", {}), "Paper account reset.")} />
      <ConfirmDialog open={ask === "delete"} onClose={() => setAsk(null)} title="Delete your account?" tone="error" confirmLabel="Delete account"
        body="Everything in your Buddy account is deleted for good. Your Zerodha account is not affected."
        onConfirm={() => { onClose(); void accountCall("/api/account/delete", { confirm: "DELETE" }).catch((e: Error) => setMsg({ ok: false, text: e.message })); }} />
    </Box>
  );
}

interface BrokerField { key: string; label: string; secret: boolean; required: boolean }
interface BrokerInfo { id: string; name: string; fields: BrokerField[]; sessionNote: string }
interface Connection { id: string; broker: string; label: string; status: string; apiKey: string | null; staticIps: string[]; hasSecret: boolean; sessionExpiresAt: string | null }

/** Settings → Connections when signed in: broker logins saved (encrypted) to the account. Built from the broker list. */
export function BrokersPanel() {
  const health = useBuddy((s) => s.health);
  const [data, setData] = useState<{ catalog: BrokerInfo[]; connections: Connection[] } | null>(null);
  const [form, setForm] = useState<Record<string, string>>({});
  const [msg, setMsg] = useState<Msg>(null);
  const load = () => void api<{ catalog: BrokerInfo[]; connections: Connection[] }>("/api/account/brokers").then(setData).catch((e: Error) => setMsg({ ok: false, text: e.message }));
  useEffect(load, []);
  if (!data) return <Typography color="text.secondary">Loading…</Typography>;
  const redirect = `${location.origin}/api/kite/callback`;
  return (
    <Box sx={{ display: "flex", flexDirection: "column", gap: 2 }}>
      {data.catalog.map((b) => {
        const conn = data.connections.find((c) => c.broker === b.id);
        return (
          <Box key={b.id} sx={{ display: "flex", flexDirection: "column", gap: 1.5 }}>
            <Box sx={{ display: "flex", alignItems: "center", gap: 1 }}>
              <Typography variant="subtitle1">{b.name}</Typography>
              {conn && <Tag tone={health?.kite === "connected" ? "ok" : "warn"}>{health?.kite === "connected" ? "Connected" : conn.status === "credentials_saved" || health?.kite === "login required" ? "Login needed" : conn.status}</Tag>}
              {conn?.apiKey && <EntityText value={conn.apiKey} muted />}
              {b.id === "kite" && health?.kiteAccount && <EntityText value={health.kiteAccount.userId} />}
            </Box>
            <Typography variant="body2" color="text.secondary">Saved to your account, encrypted. {b.sessionNote}</Typography>
            {b.fields.map((fl) => (
              <TextField key={fl.key} label={fl.label} type={fl.secret ? "password" : "text"} autoComplete="off" value={form[`${b.id}.${fl.key}`] ?? ""}
                placeholder={conn ? (fl.secret ? (conn.hasSecret ? "Saved; type to replace" : "") : fl.key === "staticIps" ? conn.staticIps.join(", ") : conn.apiKey ?? "") : ""}
                onChange={(e) => setForm({ ...form, [`${b.id}.${fl.key}`]: e.target.value })} />
            ))}
            <Box sx={{ display: "flex", gap: 1, flexWrap: "wrap" }}>
              <Button variant="contained" onClick={() => {
                const body = Object.fromEntries(b.fields.map((fl) => [fl.key, (form[`${b.id}.${fl.key}`] ?? "").trim()]).filter(([, v]) => v));
                void api(`/api/account/brokers/${b.id}`, body).then(() => { setForm({}); setMsg({ ok: true, text: "Saved to your account." }); load(); }).catch((e: Error) => setMsg({ ok: false, text: e.message }));
              }}>Save</Button>
              {b.id === "kite" && conn && (health?.kite === "connected"
                ? <Button variant="outlined" onClick={() => void api("/api/kite/logout", {}).then(() => setMsg({ ok: true, text: "Logged out of Zerodha. Today's session was revoked." })).catch((e: Error) => setMsg({ ok: false, text: e.message }))}>Log out of Zerodha</Button>
                : <Button variant="outlined" onClick={openKiteLogin}>Log in to Zerodha</Button>)}
              {conn && <Button color="error" onClick={() => void api(`/api/account/brokers/${conn.id}/delete`, {}).then(() => { setMsg({ ok: true, text: "Disconnected and removed from your account." }); load(); }).catch((e: Error) => setMsg({ ok: false, text: e.message }))}>Remove</Button>}
            </Box>
            {b.id === "kite" && <Box sx={{ display: "flex", alignItems: "center", gap: 1, flexWrap: "wrap" }}>
              <Typography variant="body2" color="text.secondary">Redirect URL for your Kite Connect app</Typography>
              <EntityText value={redirect} copy />
            </Box>}
          </Box>
        );
      })}
      {msg && <Alert severity={msg.ok ? "success" : "error"} variant="outlined">{msg.text}</Alert>}
    </Box>
  );
}
