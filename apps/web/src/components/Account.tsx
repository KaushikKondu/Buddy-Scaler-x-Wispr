// Accounts in the desktop app: the login / sign-up screen, the "verify your email" banner, the Account settings tab
// and the generic broker connections list. All calls go to the local Buddy server, which talks to the accounts backend.
import { useEffect, useState } from "react";
import Alert from "@mui/material/Alert";
import Box from "@mui/material/Box";
import Button from "@mui/material/Button";
import Divider from "@mui/material/Divider";
import Paper from "@mui/material/Paper";
import Tab from "@mui/material/Tab";
import Tabs from "@mui/material/Tabs";
import TextField from "@mui/material/TextField";
import Typography from "@mui/material/Typography";
import type { AccountState } from "@buddy/shared";
import { useBuddy } from "../store";
import { api } from "../format";
import { ConfirmDialog } from "../ui/ConfirmDialog";
import { EntityText } from "../ui/EntityText";
import { Tag } from "../ui/Tag";

type Msg = { ok: boolean; text: string } | null;
const USERNAME = /^[a-z0-9_]{3,30}$/;

async function accountCall(path: string, body: unknown = {}): Promise<AccountState> {
  const s = await api<AccountState>(path, body);
  if (s && typeof s === "object" && "status" in s) useBuddy.getState().set({ account: s });
  return s;
}

/** Google sign-in: the desktop app opens it in the system browser; in a plain browser we open a tab. */
async function startGoogle(setMsg: (m: Msg) => void) {
  try {
    const r = await api<{ url: string | null; opened: boolean }>("/api/account/google", {});
    if (!r.url) { setMsg({ ok: false, text: "Google sign-in isn't available." }); return; }
    if (!r.opened) window.open(r.url, "_blank", "noopener");
    setMsg({ ok: true, text: "Finish signing in with Google in your browser. Buddy will continue automatically." });
  } catch (e) { setMsg({ ok: false, text: (e as Error).message }); }
}

function Field(props: React.ComponentProps<typeof TextField>) {
  return <TextField fullWidth size="medium" autoComplete="off" {...props} />;
}

/** Full-screen login / sign-up / forgot password, shown until the user is signed in. */
export function AuthScreen() {
  const [tab, setTab] = useState<"login" | "signup" | "forgot">("login");
  const [f, setF] = useState({ login: "", username: "", email: "", password: "" });
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<Msg>(null);
  const [google, setGoogle] = useState(false);
  useEffect(() => { api<{ google?: boolean }>("/api/account").then((r) => setGoogle(!!r.google)).catch(() => setGoogle(false)); }, []);
  const set = (k: keyof typeof f) => (e: React.ChangeEvent<HTMLInputElement>) => setF({ ...f, [k]: e.target.value });

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true); setMsg(null);
    try {
      if (tab === "login") await accountCall("/api/account/login", { login: f.login.trim(), password: f.password });
      else if (tab === "signup") {
        const username = f.username.trim().toLowerCase();
        if (!USERNAME.test(username)) throw new Error("Username: 3–30 letters, numbers or _.");
        if (f.password.length < 10) throw new Error("Password: at least 10 characters.");
        await accountCall("/api/account/signup", { username, email: f.email.trim(), password: f.password });
      } else {
        await api("/api/account/forgot", { email: f.email.trim() });
        setMsg({ ok: true, text: "If that email has an account, we've sent a link to reset the password. It works for 1 hour." });
      }
    } catch (err) { setMsg({ ok: false, text: (err as Error).message }); }
    finally { setBusy(false); }
  };

  return (
    <Box sx={{ minHeight: "100vh", display: "grid", placeItems: "center", p: 2, position: "relative", zIndex: 2 }}>
      <Paper sx={{ width: "min(26rem, 100%)", p: 3, display: "flex", flexDirection: "column", gap: 2 }}>
        <Box sx={{ display: "flex", alignItems: "center", gap: 1 }}>
          <Box aria-hidden sx={{ width: "14px", height: "14px", borderRadius: "3px", bgcolor: "primary.main" }} />
          <Typography variant="h4" component="h1">Buddy</Typography>
        </Box>
        <Tabs value={tab} onChange={(_, v) => { setTab(v); setMsg(null); }} variant="fullWidth">
          <Tab value="login" label="Log in" />
          <Tab value="signup" label="Sign up" />
        </Tabs>
        <Box component="form" onSubmit={(e) => void submit(e)} sx={{ display: "flex", flexDirection: "column", gap: 1.5 }}>
          {tab === "login" && <>
            <Field label="Username or email" value={f.login} onChange={set("login")} autoFocus required />
            <Field label="Password" type="password" value={f.password} onChange={set("password")} required />
          </>}
          {tab === "signup" && <>
            <Field label="Username" value={f.username} onChange={set("username")} helperText="3–30 letters, numbers or _" autoFocus required />
            <Field label="Email" type="email" value={f.email} onChange={set("email")} required />
            <Field label="Password" type="password" value={f.password} onChange={set("password")} helperText="At least 10 characters" required />
          </>}
          {tab === "forgot" && <>
            <Typography variant="body2" color="text.secondary">Enter your email and we'll send a link to set a new password.</Typography>
            <Field label="Email" type="email" value={f.email} onChange={set("email")} autoFocus required />
          </>}
          <Button type="submit" variant="contained" size="large" disabled={busy}>
            {tab === "login" ? "Log in" : tab === "signup" ? "Create account" : "Send reset link"}
          </Button>
        </Box>
        {tab !== "forgot"
          ? <Button size="small" onClick={() => { setTab("forgot"); setMsg(null); }} sx={{ alignSelf: "flex-start" }}>Forgot password?</Button>
          : <Button size="small" onClick={() => { setTab("login"); setMsg(null); }} sx={{ alignSelf: "flex-start" }}>Back to log in</Button>}
        {google && <Divider>or</Divider>}
        {google && <Button variant="outlined" size="large" onClick={() => void startGoogle(setMsg)}>Continue with Google</Button>}
        {msg && <Alert severity={msg.ok ? "success" : "error"} variant="outlined">{msg.text}</Alert>}
      </Paper>
    </Box>
  );
}

/** After Google sign-in a new account has no username yet. */
export function PickUsername() {
  const [u, setU] = useState("");
  const [msg, setMsg] = useState<Msg>(null);
  const save = async () => {
    const v = u.trim().toLowerCase();
    if (!USERNAME.test(v)) { setMsg({ ok: false, text: "3–30 letters, numbers or _." }); return; }
    try { await accountCall("/api/account/username", { username: v }); } catch (e) { setMsg({ ok: false, text: (e as Error).message }); }
  };
  return (
    <Box sx={{ minHeight: "100vh", display: "grid", placeItems: "center", p: 2, position: "relative", zIndex: 2 }}>
      <Paper sx={{ width: "min(26rem, 100%)", p: 3, display: "flex", flexDirection: "column", gap: 2 }}>
        <Typography variant="h4" component="h1">Pick a username</Typography>
        <Typography variant="body2" color="text.secondary">You can log in with it or with your email.</Typography>
        <Field label="Username" value={u} onChange={(e) => setU(e.target.value)} autoFocus />
        <Button variant="contained" onClick={() => void save()}>Continue</Button>
        {msg && <Alert severity="error" variant="outlined">{msg.text}</Alert>}
      </Paper>
    </Box>
  );
}

/** Until the email is verified, trading (paper and live) and broker logins wait. */
export function VerifyBanner() {
  const account = useBuddy((s) => s.account);
  const [msg, setMsg] = useState<string | null>(null);
  if (account?.status !== "signed_in" || account.user.emailVerified) return null;
  return (
    <Alert severity="warning" variant="filled" sx={{ borderRadius: 0, alignItems: "center", position: "relative", zIndex: 3 }}
      action={<Box sx={{ display: "flex", gap: 1 }}>
        <Button color="inherit" size="small" onClick={() => void api("/api/account/resend", {}).then(() => setMsg("Sent. Check your inbox.")).catch((e: Error) => setMsg(e.message))}>Resend email</Button>
        <Button color="inherit" size="small" variant="outlined" onClick={() => void accountCall("/api/account/refresh").then((s) => { if (s.status === "signed_in" && !s.user.emailVerified) setMsg("Not verified yet. Open the link in the email first."); }).catch((e: Error) => setMsg(e.message))}>I've verified</Button>
      </Box>}>
      Verify your email to start trading: we sent a link to {account.user.email}.{msg ? ` ${msg}` : ""}
    </Alert>
  );
}

/** Settings → Account. */
export function AccountTab({ onClose }: { onClose: () => void }) {
  const account = useBuddy((s) => s.account);
  const [ask, setAsk] = useState<null | "reset" | "delete">(null);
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
        <Box sx={{ display: "flex", gap: 1, alignItems: "center" }}><EntityText value={u.email} /><Tag tone={u.emailVerified ? "ok" : "warn"}>{u.emailVerified ? "Verified" : "Not verified"}</Tag></Box>
      </Box>
      {!u.emailVerified && <Box><Button variant="tonal" onClick={run(() => api("/api/account/resend", {}), "Verification email sent.")}>Resend verification email</Button></Box>}
      <Box sx={{ display: "flex", gap: 1, flexWrap: "wrap" }}>
        <Button variant="tonal" onClick={run(() => api("/api/account/forgot", { email: u.email }), "We've emailed you a link to set a new password.")}>Change password</Button>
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
  const verified = useBuddy((s) => s.account?.status === "signed_in" && s.account.user.emailVerified);
  const [data, setData] = useState<{ catalog: BrokerInfo[]; connections: Connection[] } | null>(null);
  const [form, setForm] = useState<Record<string, string>>({});
  const [msg, setMsg] = useState<Msg>(null);
  const load = () => void api<{ catalog: BrokerInfo[]; connections: Connection[] }>("/api/account/brokers").then(setData).catch((e: Error) => setMsg({ ok: false, text: e.message }));
  useEffect(load, []);
  if (!verified) return <Alert severity="info" variant="outlined">Verify your email to connect a broker.</Alert>;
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
              {b.id === "kite" && conn && <Button variant="outlined" href="/api/kite/login">Log in to Zerodha</Button>}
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
