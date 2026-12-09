// Getting into Buddy: log in, create an account, confirm the email with a code, reset a forgotten password, pick a
// username after Google, and connect Zerodha once at the start. All of it on one screen under the tuning scale.
// Every call goes to the local Buddy server, which talks to the accounts service.
import { useEffect, useRef, useState, useSyncExternalStore, type FormEvent, type ReactNode } from "react";
import Alert from "@mui/material/Alert";
import Box from "@mui/material/Box";
import Button from "@mui/material/Button";
import IconButton from "@mui/material/IconButton";
import InputAdornment from "@mui/material/InputAdornment";
import Link from "@mui/material/Link";
import TextField from "@mui/material/TextField";
import Typography from "@mui/material/Typography";
import useMediaQuery from "@mui/material/useMediaQuery";
import Visibility from "@mui/icons-material/VisibilityOutlined";
import VisibilityOff from "@mui/icons-material/VisibilityOffOutlined";
import type { AccountState } from "@buddy/shared";
import { useBuddy } from "../../store";
import { api } from "../../format";
import { BrokersPanel } from "../Account";
import { CodeField } from "./CodeField";
import { TuningScale } from "./TuningScale";

type Msg = { ok: boolean; text: string } | null;
const USERNAME = /^[a-z0-9_]{3,30}$/;
/** After this long a request is probably waiting for the account server to wake (it sleeps when idle). */
const SLOW_MS = 2000;

/** POST to the local server; keeps the server's extra fields (code, email) on a thrown error and updates the account state. */
async function call<T>(path: string, body: unknown): Promise<T> {
  const res = await fetch(path, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw Object.assign(new Error((data as { error?: string }).error ?? `Request failed (${res.status})`), data as { code?: string; email?: string });
  if (data && typeof data === "object" && "status" in data) useBuddy.getState().set({ account: data as AccountState });
  return data as T;
}

// ---- first-run onboarding (connect Zerodha once, right after the account is created) ----
const ONBOARD_KEY = "buddy.onboard.v1";
const onboardListeners = new Set<() => void>();
export const onboarding = {
  start(userId: string) { try { localStorage.setItem(ONBOARD_KEY, userId); } catch { /* private mode */ } onboardListeners.forEach((l) => l()); },
  finish() { try { localStorage.removeItem(ONBOARD_KEY); } catch { /* private mode */ } onboardListeners.forEach((l) => l()); },
};
/** Whether this user still has the "Connect Zerodha" step to see. */
export function useOnboarding(userId: string | undefined) {
  const pending = useSyncExternalStore((l) => { onboardListeners.add(l); return () => onboardListeners.delete(l); }, () => { try { return localStorage.getItem(ONBOARD_KEY); } catch { return null; } });
  return !!userId && pending === userId;
}

// ---- pieces ----
function useSlow(busy: boolean) {
  const [slow, setSlow] = useState(false);
  useEffect(() => {
    if (!busy) { setSlow(false); return; }
    const t = setTimeout(() => setSlow(true), SLOW_MS);
    return () => clearTimeout(t);
  }, [busy]);
  return slow;
}

function PasswordField(props: React.ComponentProps<typeof TextField>) {
  const [show, setShow] = useState(false);
  return (
    <TextField fullWidth size="medium" {...props} type={show ? "text" : "password"}
      slotProps={{ inputLabel: { required: false }, input: { endAdornment: (
        <InputAdornment position="end">
          <IconButton size="small" edge="end" aria-label={show ? "Hide password" : "Show password"} onClick={() => setShow(!show)}>
            {show ? <VisibilityOff fontSize="small" /> : <Visibility fontSize="small" />}
          </IconButton>
        </InputAdornment>
      ) } }} />
  );
}
// Every field on these screens is required, so the label carries no asterisk.
const Field = ({ slotProps, ...props }: React.ComponentProps<typeof TextField>) => <TextField fullWidth size="medium" {...props} slotProps={{ ...slotProps, inputLabel: { required: false } }} />;

/** Buddy's mark, as in the terminal's header. */
function Mark() {
  return (
    <Box sx={{ display: "flex", alignItems: "center", gap: 1, px: { xs: 2, sm: 4 }, height: "4rem" }}>
      <Box aria-hidden sx={{ width: "14px", height: "14px", borderRadius: "3px", bgcolor: "primary.main", boxShadow: "0 0 14px rgba(255, 176, 0, 0.45)" }} />
      <Typography variant="h4" component="span" sx={{ fontWeight: 500 }}>Buddy</Typography>
    </Box>
  );
}

/** The screen every step shares: mark, dial, then one calm column with the headline, the form and any message. */
function Frame({ step, searching, title, lead, children, status }: {
  step: number; searching: boolean; title: string; lead: ReactNode; children: ReactNode; status?: ReactNode;
}) {
  const reducedMotion = useMediaQuery("(prefers-reduced-motion: reduce)");
  const heading = useRef<HTMLHeadingElement>(null);
  // A step without a field to type into moves focus to its headline, so keyboard and screen-reader users hear
  // where they are; a step with one keeps the focus its first field took (autoFocus).
  useEffect(() => { if (!document.activeElement || document.activeElement === document.body) heading.current?.focus({ preventScroll: true }); }, [title]);
  return (
    <Box sx={{ minHeight: "100vh", display: "flex", flexDirection: "column", bgcolor: "background.default", position: "relative", zIndex: 2 }}>
      <Mark />
      <TuningScale step={step} searching={searching} reducedMotion={reducedMotion} />
      <Box component="main" sx={{ flex: 1, display: "flex", justifyContent: "center", px: { xs: 2, sm: 4 }, pt: { xs: 5, sm: 9 }, pb: 6 }}>
        <Box sx={{ width: "min(26rem, 100%)", display: "flex", flexDirection: "column", gap: 3 }}>
          <Box>
            <Typography ref={heading} tabIndex={-1} variant="h2" component="h1" sx={{ fontWeight: 600, outline: "none", textWrap: "balance" }}>{title}</Typography>
            <Typography color="text.secondary" sx={{ mt: 1, textWrap: "pretty" }}>{lead}</Typography>
          </Box>
          {children}
          <Box role="status" aria-live="polite" sx={{ display: "contents" }}>{status}</Box>
        </Box>
      </Box>
    </Box>
  );
}

const Waking = () => (
  <Typography variant="body2" color="text.secondary">
    Waking Buddy's account server. It sleeps when nobody has used it for a while, so the first login of the day can take up to 30 seconds.
  </Typography>
);

function Message({ msg }: { msg: Msg }) {
  return msg ? <Alert severity={msg.ok ? "success" : "error"} variant="outlined">{msg.text}</Alert> : null;
}

// ---- the signed-out screen ----
type View = "login" | "signup" | "verify" | "forgot" | "reset";

/** The only screen until someone is signed in with a confirmed email. Nothing of the terminal shows before. */
export function AuthScreen({ reconnecting = false, ended }: { reconnecting?: boolean; ended?: string }) {
  const [view, setView] = useState<View>("login");
  const [f, setF] = useState({ login: "", username: "", email: "", password: "", code: "" });
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<Msg>(ended ? { ok: false, text: ended } : null);
  const [codeError, setCodeError] = useState(false);
  const [cooldown, setCooldown] = useState(0);
  const [google, setGoogle] = useState(false);
  const slow = useSlow(busy);
  useEffect(() => { void api<{ google?: boolean }>("/api/account").then((r) => setGoogle(!!r.google)).catch(() => setGoogle(false)); }, []);
  useEffect(() => { if (cooldown <= 0) return; const t = setTimeout(() => setCooldown(cooldown - 1), 1000); return () => clearTimeout(t); }, [cooldown]);
  const set = (k: keyof typeof f) => (e: React.ChangeEvent<HTMLInputElement>) => setF({ ...f, [k]: e.target.value });
  const go = (v: View, keepMsg = false) => { setView(v); if (!keepMsg) setMsg(null); setCodeError(false); setF((x) => ({ ...x, code: "" })); };

  /** Runs one request with the busy state and turns a failure into the on-screen message. */
  const run = async (fn: () => Promise<void>) => {
    setBusy(true); setMsg(null);
    try { await fn(); } catch (err) { setMsg({ ok: false, text: (err as Error).message }); }
    finally { setBusy(false); }
  };

  const logIn = () => run(async () => {
    try { await call("/api/account/login", { login: f.login.trim(), password: f.password }); }
    catch (err) {
      const e = err as Error & { code?: string; email?: string };
      if (e.code !== "verify_email") throw e;
      // Right password, email not confirmed yet: send a fresh code and ask for it.
      const email = e.email ?? (f.login.includes("@") ? f.login.trim() : "");
      setF((x) => ({ ...x, email }));
      if (email) { await api("/api/account/resend", { email }).catch(() => undefined); setCooldown(30); }
      go("verify");
    }
  });

  const signUp = () => run(async () => {
    const username = f.username.trim().toLowerCase();
    if (!USERNAME.test(username)) throw new Error("Choose a username of 3 to 30 lowercase letters, numbers or underscores.");
    if (f.password.length < 10) throw new Error("Choose a password of at least 10 characters.");
    const r = await call<{ verify: string }>("/api/account/signup", { username, email: f.email.trim(), password: f.password });
    setF((x) => ({ ...x, email: r.verify }));
    setCooldown(30);
    go("verify");
  });

  const verify = (code = f.code) => run(async () => {
    setCodeError(false);
    try {
      const s = await call<AccountState>("/api/account/verify", { email: f.email, code });
      if (s.status === "signed_in") onboarding.start(s.user.id); // a new account: offer to connect Zerodha next
    } catch (e) { setCodeError(true); throw e; }
  });

  const resend = () => run(async () => {
    await api("/api/account/resend", { email: f.email });
    setCooldown(30);
    setMsg({ ok: true, text: `Sent a new code to ${f.email}.` });
  });

  const forgot = () => run(async () => {
    await api("/api/account/forgot", { email: f.email.trim() });
    setCooldown(30);
    go("reset");
  });

  const reset = () => run(async () => {
    if (f.password.length < 10) throw new Error("Choose a password of at least 10 characters.");
    try { await api("/api/account/reset", { email: f.email.trim(), code: f.code, password: f.password }); }
    catch (e) { setCodeError(true); throw e; }
    setF((x) => ({ ...x, login: x.email.trim(), password: "", code: "" }));
    go("login", true);
    setMsg({ ok: true, text: "Password changed. Log in with your new password." });
  });

  const startGoogle = () => run(async () => {
    const r = await api<{ url: string | null; opened: boolean }>("/api/account/google", {});
    if (!r.url) throw new Error("Google sign-in isn't available right now. Log in with your email instead.");
    if (!r.opened) window.open(r.url, "_blank", "noopener");
    setMsg({ ok: true, text: "Finish signing in with Google in your browser. Buddy continues by itself." });
  });

  const submit = (fn: () => Promise<void>) => (e: FormEvent) => { e.preventDefault(); if (!busy) void fn(); };
  const searching = (busy && slow) || reconnecting;
  const status = <>
    <Message msg={msg} />
    {busy && slow && <Waking />}
    {reconnecting && !busy && <Typography variant="body2" color="text.secondary">Restoring your saved login. Buddy's account server is waking up; this can take up to 30 seconds.</Typography>}
  </>;
  const googleButton = google && <>
    <Button variant="outlined" size="large" disabled={busy} onClick={() => void startGoogle()}>Continue with Google</Button>
    <Typography variant="body2" color="text.secondary" sx={{ textAlign: "center", mt: -1.5 }}>or with your email</Typography>
  </>;
  const resendButton = (
    <Button variant="text" color="inherit" disabled={busy || cooldown > 0 || !f.email} onClick={() => void resend()} sx={{ alignSelf: "flex-start", ml: -1.5 }}>
      {cooldown > 0 ? `Send a new code in ${cooldown}s` : "Send a new code"}
    </Button>
  );

  if (view === "verify") return (
    <Frame step={1} searching={searching} title="Check your email" status={status}
      lead={<>Enter the 6-digit code we sent to <Box component="strong" sx={{ color: "text.primary", fontWeight: 500 }}>{f.email || "your email"}</Box>. It works for 10 minutes.</>}>
      <Box component="form" onSubmit={submit(() => verify())} sx={{ display: "flex", flexDirection: "column", gap: 2.5 }}>
        <CodeField value={f.code} onChange={(code) => { setF({ ...f, code }); setCodeError(false); }} onComplete={(code) => { if (!busy) void verify(code); }} disabled={busy} error={codeError} autoFocus />
        <Button type="submit" variant="contained" size="large" disabled={busy || f.code.length !== 6}>{busy ? "Confirming…" : "Confirm email"}</Button>
        <Box sx={{ display: "flex", flexDirection: "column", gap: 0.5 }}>
          {resendButton}
          <Typography variant="body2" color="text.secondary">Not there? Check your spam folder, or <Link component="button" type="button" onClick={() => go("signup")}>use a different email</Link>.</Typography>
        </Box>
      </Box>
    </Frame>
  );

  if (view === "reset") return (
    <Frame step={0} searching={searching} title="Choose a new password" status={status}
      lead={<>If <Box component="strong" sx={{ color: "text.primary", fontWeight: 500 }}>{f.email}</Box> has a Buddy account, we've sent it a 6-digit code. Enter it with your new password.</>}>
      <Box component="form" onSubmit={submit(reset)} sx={{ display: "flex", flexDirection: "column", gap: 2.5 }}>
        <CodeField value={f.code} onChange={(code) => { setF({ ...f, code }); setCodeError(false); }} disabled={busy} error={codeError} autoFocus />
        <PasswordField label="New password" value={f.password} onChange={set("password")} helperText="At least 10 characters" required autoComplete="new-password" />
        <Button type="submit" variant="contained" size="large" disabled={busy || f.code.length !== 6}>{busy ? "Saving…" : "Save new password"}</Button>
        <Box sx={{ display: "flex", flexDirection: "column", gap: 0.5 }}>
          <Button variant="text" color="inherit" disabled={busy || cooldown > 0} onClick={() => void forgot()} sx={{ alignSelf: "flex-start", ml: -1.5 }}>
            {cooldown > 0 ? `Send a new code in ${cooldown}s` : "Send a new code"}
          </Button>
          <Link component="button" type="button" variant="body2" onClick={() => go("login")} sx={{ alignSelf: "flex-start" }}>Back to log in</Link>
        </Box>
      </Box>
    </Frame>
  );

  if (view === "forgot") return (
    <Frame step={0} searching={searching} title="Reset your password" lead="Enter your account's email and we'll send you a 6-digit code." status={status}>
      <Box component="form" onSubmit={submit(forgot)} sx={{ display: "flex", flexDirection: "column", gap: 2.5 }}>
        <Field label="Email" type="email" value={f.email} onChange={set("email")} autoFocus required autoComplete="email" />
        <Button type="submit" variant="contained" size="large" disabled={busy}>{busy ? "Sending…" : "Send code"}</Button>
        <Link component="button" type="button" variant="body2" onClick={() => go("login")} sx={{ alignSelf: "flex-start" }}>Back to log in</Link>
      </Box>
    </Frame>
  );

  if (view === "signup") return (
    <Frame step={0} searching={searching} title="Create your Buddy account" status={status}
      lead="Buddy starts on paper trading. Connect Zerodha when you want to trade live.">
      {googleButton}
      <Box component="form" onSubmit={submit(signUp)} sx={{ display: "flex", flexDirection: "column", gap: 2.25 }}>
        <Field label="Username" value={f.username} onChange={set("username")} helperText="3 to 30 lowercase letters, numbers or underscores" autoFocus required autoComplete="username" slotProps={{ htmlInput: { autoCapitalize: "none", spellCheck: false } }} />
        <Field label="Email" type="email" value={f.email} onChange={set("email")} required autoComplete="email" />
        <PasswordField label="Password" value={f.password} onChange={set("password")} helperText="At least 10 characters" required autoComplete="new-password" />
        <Button type="submit" variant="contained" size="large" disabled={busy}>{busy ? "Creating account…" : "Create account"}</Button>
      </Box>
      <Typography variant="body2" color="text.secondary">Already have an account? <Link component="button" type="button" onClick={() => go("login")}>Log in</Link></Typography>
    </Frame>
  );

  return (
    <Frame step={0} searching={searching} title="Log in to Buddy" status={status}
      lead="Your risk limits, paper trades and Zerodha connection are saved to your account.">
      {googleButton}
      <Box component="form" onSubmit={submit(logIn)} sx={{ display: "flex", flexDirection: "column", gap: 2.25 }}>
        <Field label="Email or username" value={f.login} onChange={set("login")} autoFocus required autoComplete="username" slotProps={{ htmlInput: { autoCapitalize: "none", spellCheck: false } }} />
        <Box sx={{ display: "flex", flexDirection: "column", gap: 0.75 }}>
          <PasswordField label="Password" value={f.password} onChange={set("password")} required autoComplete="current-password" />
          <Link component="button" type="button" variant="body2" onClick={() => { setF((x) => ({ ...x, email: x.login.includes("@") ? x.login.trim() : x.email })); go("forgot"); }} sx={{ alignSelf: "flex-end" }}>Forgot password?</Link>
        </Box>
        <Button type="submit" variant="contained" size="large" disabled={busy}>{busy ? "Logging in…" : "Log in"}</Button>
      </Box>
      <Typography variant="body2" color="text.secondary">New to Buddy? <Link component="button" type="button" onClick={() => go("signup")}>Create an account</Link></Typography>
    </Frame>
  );
}

// ---- signed in, one step left ----

/** After Google sign-in a new account has no username yet. */
export function PickUsername({ userId }: { userId: string }) {
  const [u, setU] = useState("");
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<Msg>(null);
  const slow = useSlow(busy);
  const save = async (e: FormEvent) => {
    e.preventDefault();
    const v = u.trim().toLowerCase();
    if (!USERNAME.test(v)) { setMsg({ ok: false, text: "Use 3 to 30 lowercase letters, numbers or underscores." }); return; }
    setBusy(true); setMsg(null);
    try { onboarding.start(userId); await call("/api/account/username", { username: v }); }
    catch (err) { onboarding.finish(); setMsg({ ok: false, text: (err as Error).message }); }
    finally { setBusy(false); }
  };
  return (
    <Frame step={0} searching={busy && slow} title="Choose a username" lead="You can log in with it or with your email." status={<><Message msg={msg} />{busy && slow && <Waking />}</>}>
      <Box component="form" onSubmit={(e) => void save(e)} sx={{ display: "flex", flexDirection: "column", gap: 2.25 }}>
        <Field label="Username" value={u} onChange={(e) => setU(e.target.value)} helperText="3 to 30 lowercase letters, numbers or underscores" autoFocus required autoComplete="username" slotProps={{ htmlInput: { autoCapitalize: "none", spellCheck: false } }} />
        <Button type="submit" variant="contained" size="large" disabled={busy}>{busy ? "Saving…" : "Continue"}</Button>
      </Box>
    </Frame>
  );
}

/** Once, right after a new account: connect Zerodha now, or start on paper trading and do it later in Settings. */
export function ConnectBrokerStep() {
  const kite = useBuddy((s) => s.health?.kite);
  const connected = kite === "connected";
  return (
    <Frame step={2} searching={false} title="Connect Zerodha"
      lead="Add the API key and secret of your Kite Connect app, then log in to Zerodha. You can also do this later in Settings.">
      <BrokersPanel />
      <Box sx={{ display: "flex", gap: 1, flexWrap: "wrap" }}>
        <Button variant={connected ? "contained" : "outlined"} size="large" onClick={() => onboarding.finish()}>
          {connected ? "Start trading" : "Skip for now and paper trade"}
        </Button>
      </Box>
    </Frame>
  );
}
