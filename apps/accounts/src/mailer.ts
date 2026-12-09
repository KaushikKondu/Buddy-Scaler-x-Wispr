import type { AccountsConfig } from "./config.js";

export interface Mail { to: string; subject: string; text: string; html: string }
export interface Mailer { mode: "brevo" | "log"; send(m: Mail): Promise<void>; /** Last messages, for tests and the dev log. */ outbox: Mail[] }

const BREVO_URL = "https://api.brevo.com/v3/smtp/email";

/** "Buddy <me@gmail.com>" or "me@gmail.com" → { name, email }. */
export function parseSender(from: string): { name: string; email: string } {
  const m = from.trim().match(/^(.*?)\s*<([^>]+)>$/);
  return m ? { name: m[1]!.replace(/^"|"$/g, "").trim() || "Buddy", email: m[2]!.trim() } : { name: "Buddy", email: from.trim() };
}

/**
 * Sends through Brevo's HTTPS API (https://api.brevo.com). Plain HTTPS, so it works on hosts that block SMTP ports
 * (Render's free plan blocks 25, 465 and 587). Needs BREVO_API_KEY and EMAIL_FROM, a sender verified in Brevo.
 * Without them, emails are printed to the log instead (development).
 * A failed send is logged, not thrown: sign-up still succeeds and the user can ask for the email again.
 */
export function createMailer(cfg: AccountsConfig, log: (msg: string) => void, fetchImpl: typeof fetch = fetch): Mailer {
  const outbox: Mail[] = [];
  const keep = (m: Mail) => { outbox.push(m); if (outbox.length > 50) outbox.shift(); };
  if (!cfg.BREVO_API_KEY || !cfg.EMAIL_FROM) {
    return { mode: "log", outbox, send: async (m) => { keep(m); log(`[email not sent: BREVO_API_KEY / EMAIL_FROM not set] to=${m.to} subject="${m.subject}"\n${m.text}`); } };
  }
  const sender = parseSender(cfg.EMAIL_FROM);
  const apiKey = cfg.BREVO_API_KEY;
  return {
    mode: "brevo", outbox,
    send: async (m) => {
      keep(m);
      try {
        const res = await fetchImpl(BREVO_URL, {
          method: "POST",
          headers: { "api-key": apiKey, "content-type": "application/json", accept: "application/json" },
          body: JSON.stringify({ sender, to: [{ email: m.to }], subject: m.subject, textContent: m.text, htmlContent: m.html }),
          signal: AbortSignal.timeout(15_000),
        });
        if (!res.ok) log(`[email failed] Brevo answered ${res.status}: ${(await res.text()).slice(0, 300)} (to=${m.to} subject="${m.subject}")`);
      } catch (e) {
        log(`[email failed] couldn't reach Brevo: ${(e as Error).message} (to=${m.to} subject="${m.subject}")`);
      }
    },
  };
}

// Emails carry a 6-digit code to type into Buddy, never a link: nothing to click, nothing to phish with.
// Inline styles only (email clients drop <style>); Buddy's colours: black lacquer, ivory print, valve amber.
const esc = (v: string) => v.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);

const codeMail = (title: string, lead: string, code: string, foot: string) =>
  `<div style="background:#060708;padding:40px 16px;font-family:-apple-system,'Segoe UI',Helvetica,Arial,sans-serif;color:#e9e1cc">` +
  `<div style="max-width:440px;margin:0 auto">` +
  `<p style="margin:0 0 32px;font-size:15px;font-weight:700;letter-spacing:0.02em"><span style="display:inline-block;width:10px;height:10px;border-radius:2px;background:#ffb000;margin-right:8px"></span>Buddy</p>` +
  `<h1 style="margin:0 0 12px;font-size:22px;line-height:1.3;font-weight:600;color:#e9e1cc">${esc(title)}</h1>` +
  `<p style="margin:0 0 28px;font-size:15px;line-height:1.55;color:#8a8578">${esc(lead)}</p>` +
  `<p style="margin:0 0 28px;padding:18px 0;border-top:1px solid #20242a;border-bottom:1px solid #20242a;font-family:'JetBrains Mono',SFMono-Regular,Menlo,Consolas,monospace;font-size:34px;letter-spacing:0.32em;color:#ffb000">${esc(code)}</p>` +
  `<p style="margin:0;font-size:13px;line-height:1.55;color:#8a8578">${esc(foot)}</p>` +
  `</div></div>`;

export const verifyCode = (to: string, code: string): Mail => ({
  to, subject: `${code} is your Buddy code`,
  text: `Your Buddy verification code: ${code}\n\nType it into Buddy to finish creating your account. It works for 10 minutes.\nIf you didn't sign up for Buddy, ignore this email.`,
  html: codeMail("Confirm your email", "Type this code into Buddy to finish creating your account.", code, "The code works for 10 minutes. If you didn't sign up for Buddy, ignore this email."),
});

export const resetCode = (to: string, code: string): Mail => ({
  to, subject: `${code} is your Buddy password reset code`,
  text: `Your Buddy password reset code: ${code}\n\nType it into Buddy, then choose a new password. It works for 10 minutes.\nIf you didn't ask to reset your password, ignore this email: your password stays the same.`,
  html: codeMail("Reset your password", "Type this code into Buddy, then choose a new password.", code, "The code works for 10 minutes. If you didn't ask for this, ignore this email: your password stays the same."),
});
