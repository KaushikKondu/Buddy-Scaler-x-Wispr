// Accounts in the desktop app: the login / sign-up screen, the "verify your email" banner, the Account settings tab
// and the generic broker connections list. All calls go to the local Buddy server, which talks to the accounts backend.
import { useEffect, useState } from "react";
import Alert from "@mui/material/Alert";
import Box from "@mui/material/Box";
import Button from "@mui/material/Button";
import Divider from "@mui/material/Divider";
import Paper from "@mui/material/Paper";
import IconButton from "@mui/material/IconButton";
import InputAdornment from "@mui/material/InputAdornment";
import Link from "@mui/material/Link";
import CheckIcon from "@mui/icons-material/Check";
import MailIcon from "@mui/icons-material/MarkEmailUnreadOutlined";
import Visibility from "@mui/icons-material/VisibilityOutlined";
import VisibilityOff from "@mui/icons-material/VisibilityOffOutlined";
import TextField from "@mui/material/TextField";
import Typography from "@mui/material/Typography";
import type { AccountState } from "@buddy/shared";
import { useBuddy } from "../store";
import { fonts } from "../theme/tokens";
import { api, openKiteLogin } from "../format";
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

/** api() that keeps the server's extra fields (code, email) on the thrown error. */
async function call<T>(path: string, body: unknown): Promise<T> {
  const res = await fetch(path, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw Object.assign(new Error((data as { error?: string }).error ?? `Request failed (${res.status})`), data as { code?: string; email?: string });
  if (data && typeof data === "object" && "status" in data) useBuddy.getState().set({ account: data as AccountState });
  return data as T;
}

function Field(props: React.ComponentProps<typeof TextField>) {
  return <TextField fullWidth size="medium" autoComplete="off" {...props} />;
}

function PasswordField(props: React.ComponentProps<typeof TextField>) {
  const [show, setShow] = useState(false);
  return (
    <Field {...props} type={show ? "text" : "password"}
      slotProps={{ input: { endAdornment: (
        <InputAdornment position="end">
          <IconButton size="small" edge="end" aria-label={show ? "Hide password" : "Show password"} onClick={() => setShow(!show)}>
            {show ? <VisibilityOff fontSize="small" /> : <Visibility fontSize="small" />}
          </IconButton>
        </InputAdornment>
      ) } }} />
  );
}

const SAMPLES = ["Nifty ka 24000 CE ke 2 lots le lo", "make that 1 lot instead", "aaj ka P&L kitna hua?"];
const FACTS = ["Paper trading until you choose to go live", "Every order checked against your risk limits", "Live orders leave from your own static IP"];

/** Left half of the login screen: what Buddy is. Hidden on narrow windows. */
function BrandPanel() {
  return (
    <Box sx={{
      display: { xs: "none", md: "flex" }, flexDirection: "column", justifyContent: "space-between", p: 6, gap: 4,
      borderRight: 1, borderColor: "divider", position: "relative", overflow: "hidden",
      backgroundColor: "background.default",
      backgroundImage: "radial-gradient(circle, rgba(255,176,0,0.10) 1px, transparent 1.6px)", backgroundSize: "14px 14px",
    }}>
      <Box sx={{ display: "flex", alignItems: "center", gap: 1.25 }}>
        <Box aria-hidden sx={{ width: "0.9rem", height: "0.9rem", borderRadius: "3px", bgcolor: "primary.main", boxShadow: "0 0 18px rgba(255,176,0,0.55)" }} />
        <Typography variant="h5" component="span" sx={{ fontWeight: 700, letterSpacing: "0.02em" }}>Buddy</Typography>
      </Box>
      <Box sx={{ display: "flex", flexDirection: "column", gap: 3, maxWidth: "30rem" }}>
        <Typography variant="eyebrow" color="primary.main">Voice-first trading terminal</Typography>
        <Typography component="p" sx={{ fontWeight: 700, lineHeight: 1.05, fontSize: "clamp(2.2rem, 3.4vw, 3.4rem)", letterSpacing: "-0.01em" }}>
          Talk to your<br /><Box component="span" sx={{ color: "primary.main" }}>trading terminal.</Box>
        </Typography>
        <Typography color="text.secondary">In English or Hinglish. Buddy finds the exact instrument, checks your risk limits and places the order with Zerodha Kite.</Typography>
        <Box sx={{ display: "flex", flexDirection: "column", gap: 1 }}>
          {SAMPLES.map((t) => (
            <Box key={t} sx={{ alignSelf: "flex-start", px: 1.5, py: 0.75, borderRadius: 2, border: 1, borderColor: "divider", bgcolor: "rgba(255,255,255,0.03)", fontFamily: fonts.mono, fontSize: "0.85rem" }}>
              <Box component="span" sx={{ color: "primary.main", mr: 1 }}>›</Box>{t}
            </Box>
          ))}
        </Box>
      </Box>
      <Box component="ul" sx={{ m: 0, p: 0, listStyle: "none", display: "flex", flexDirection: "column", gap: 1 }}>
        {FACTS.map((t) => (
          <Box component="li" key={t} sx={{ display: "flex", gap: 1, alignItems: "center", color: "text.secondary", fontSize: "0.9rem" }}>
            <CheckIcon fontSize="small" sx={{ color: "primary.main" }} />{t}
          </Box>
        ))}
      </Box>
    </Box>
  );
}

type View = "login" | "signup" | "forgot" | "verify";

/**
 * The only screen until someone is signed in with a verified email: log in, sign up, forgot password, and
 * "check your inbox" after sign-up (or a login whose email isn't verified yet). Nothing of the terminal shows before.
 */
export function AuthScreen({ reconnecting = false }: { reconnecting?: boolean }) {
  const [view, setView] = useState<View>("login");
  const [f, setF] = useState({ login: "", username: "", email: "", password: "" });
  const [pending, setPending] = useState<{ email: string; login: string; password: string } | null>(null); // awaiting verification
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<Msg>(null);
  const [google, setGoogle] = useState(false);
  useEffect(() => { api<{ google?: boolean }>("/api/account").then((r) => setGoogle(!!r.google)).catch(() => setGoogle(false)); }, []);
  const set = (k: keyof typeof f) => (e: React.ChangeEvent<HTMLInputElement>) => setF({ ...f, [k]: e.target.value });
  const go = (v: View) => { setView(v); setMsg(null); };

  const logIn = async (login: string, password: string) => {
    try { await call("/api/account/login", { login, password }); }
    catch (err) {
      const e = err as Error & { code?: string; email?: string };
      if (e.code === "verify_email") { setPending({ email: e.email ?? (login.includes("@") ? login : ""), login, password }); go("verify"); return false; }
      throw e;
    }
    return true;
  };

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true); setMsg(null);
    try {
      if (view === "login") await logIn(f.login.trim(), f.password);
      else if (view === "signup") {
        const username = f.username.trim().toLowerCase();
        if (!USERNAME.test(username)) throw new Error("Username: 3–30 letters, numbers or _.");
        if (f.password.length < 10) throw new Error("Password: at least 10 characters.");
        const r = await call<{ verify: string }>("/api/account/signup", { username, email: f.email.trim(), password: f.password });
        setPending({ email: r.verify, login: username, password: f.password });
        go("verify");
      } else if (view === "forgot") {
        await api("/api/account/forgot", { email: f.email.trim() });
        setMsg({ ok: true, text: "If that email has an account, we've sent a link to set a new password. It works for 1 hour." });
      }
    } catch (err) { setMsg({ ok: false, text: (err as Error).message }); }
    finally { setBusy(false); }
  };

  /** "I've verified": log in with what they just typed (kept in memory on this screen only). */
  const continueAfterVerify = async () => {
    if (!pending) { go("login"); return; }
    setBusy(true); setMsg(null);
    try {
      if (!(await logIn(pending.login, pending.password))) setMsg({ ok: false, text: "Not verified yet. Open the link in the email first, then try again." });
    } catch (err) { setMsg({ ok: false, text: (err as Error).message }); }
    finally { setBusy(false); }
  };
  const resend = async () => {
    if (!pending?.email) return;
    setBusy(true);
    try { await api("/api/account/resend", { email: pending.email }); setMsg({ ok: true, text: `Sent a new link to ${pending.email}.` }); }
    catch (err) { setMsg({ ok: false, text: (err as Error).message }); }
    finally { setBusy(false); }
  };

  const title = { login: "Welcome back", signup: "Create your account", forgot: "Reset your password", verify: "Check your inbox" }[view];
  const subtitle = {
    login: "Log in to your Buddy account.",
    signup: "Your settings, paper trades and broker logins stay with your account.",
    forgot: "Enter your email and we'll send you a link to set a new password.",
    verify: pending?.email ? `We sent a verification link to ${pending.email}. Open it, then come back here.` : "Open the verification link we emailed you, then come back here.",
  }[view];

  return (
    <Box sx={{ minHeight: "100vh", display: "grid", gridTemplateColumns: { xs: "1fr", md: "1.1fr 1fr" }, position: "relative", zIndex: 2, bgcolor: "background.default" }}>
      <BrandPanel />
      <Box sx={{ display: "grid", placeItems: "center", p: { xs: 2, sm: 4 } }}>
        <Box sx={{ width: "min(25rem, 100%)", display: "flex", flexDirection: "column", gap: 2.5 }}>
          <Box sx={{ display: { xs: "flex", md: "none" }, alignItems: "center", gap: 1 }}>
            <Box aria-hidden sx={{ width: "0.8rem", height: "0.8rem", borderRadius: "3px", bgcolor: "primary.main" }} />
            <Typography variant="h6" component="span" sx={{ fontWeight: 700 }}>Buddy</Typography>
          </Box>
          {view === "verify" && <MailIcon sx={{ fontSize: "2.5rem", color: "primary.main" }} />}
          <Box>
            <Typography component="h1" sx={{ fontWeight: 700, fontSize: "1.9rem", lineHeight: 1.15 }}>{title}</Typography>
            <Typography color="text.secondary" sx={{ mt: 0.75 }}>{subtitle}</Typography>
          </Box>

          {view === "verify" ? (
            <Box sx={{ display: "flex", flexDirection: "column", gap: 1.5 }}>
              <Button variant="contained" size="large" disabled={busy} onClick={() => void continueAfterVerify()}>I've verified, continue</Button>
              <Button variant="outlined" size="large" disabled={busy || !pending?.email} onClick={() => void resend()}>Resend email</Button>
              <Typography variant="body2" color="text.secondary">Can't find it? Check your spam folder. The link works for 24 hours.</Typography>
              <Button size="small" sx={{ alignSelf: "flex-start" }} onClick={() => { setPending(null); go("login"); }}>Back to log in</Button>
            </Box>
          ) : (
            <>
              {google && view !== "forgot" && <>
                <Button variant="outlined" size="large" onClick={() => void startGoogle(setMsg)}>Continue with Google</Button>
                <Divider sx={{ color: "text.secondary", fontSize: "0.8rem" }}>or with email</Divider>
              </>}
              <Box component="form" onSubmit={(e) => void submit(e)} sx={{ display: "flex", flexDirection: "column", gap: 1.75 }}>
                {view === "login" && <>
                  <Field label="Username or email" value={f.login} onChange={set("login")} autoFocus required autoComplete="username" />
                  <PasswordField label="Password" value={f.password} onChange={set("password")} required autoComplete="current-password" />
                  <Button size="small" sx={{ alignSelf: "flex-end", mt: -1 }} onClick={() => go("forgot")}>Forgot password?</Button>
                </>}
                {view === "signup" && <>
                  <Field label="Username" value={f.username} onChange={set("username")} helperText="3–30 letters, numbers or _" autoFocus required autoComplete="username" />
                  <Field label="Email" type="email" value={f.email} onChange={set("email")} required autoComplete="email" />
                  <PasswordField label="Password" value={f.password} onChange={set("password")} helperText="At least 10 characters" required autoComplete="new-password" />
                </>}
                {view === "forgot" && <Field label="Email" type="email" value={f.email} onChange={set("email")} autoFocus required autoComplete="email" />}
                <Button type="submit" variant="contained" size="large" disabled={busy}>
                  {busy ? "Please wait…" : view === "login" ? "Log in" : view === "signup" ? "Create account" : "Send reset link"}
                </Button>
              </Box>
              <Typography variant="body2" color="text.secondary" sx={{ textAlign: "center" }}>
                {view === "login" && <>New to Buddy? <Link component="button" type="button" onClick={() => go("signup")}>Create an account</Link></>}
                {view === "signup" && <>Already have an account? <Link component="button" type="button" onClick={() => go("login")}>Log in</Link></>}
                {view === "forgot" && <Link component="button" type="button" onClick={() => go("login")}>Back to log in</Link>}
              </Typography>
            </>
          )}

          {msg && <Alert severity={msg.ok ? "success" : "error"} variant="outlined">{msg.text}</Alert>}
          {reconnecting && <Alert severity="info" variant="outlined">Reconnecting to Buddy's account service to restore your login. It can take up to a minute to wake up.</Alert>}
        </Box>
      </Box>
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
        <EntityText value={u.email} />
      </Box>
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
