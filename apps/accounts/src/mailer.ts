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

const wrap = (title: string, body: string, url: string, button: string) =>
  `<div style="font-family:system-ui,sans-serif;max-width:480px;margin:auto;padding:24px"><h2>${title}</h2><p>${body}</p>` +
  `<p><a href="${url}" style="display:inline-block;background:#111;color:#fff;padding:10px 16px;border-radius:8px;text-decoration:none">${button}</a></p>` +
  `<p style="color:#666;font-size:13px">Or open this link: ${url}</p><p style="color:#666;font-size:13px">If you didn't ask for this, ignore this email.</p></div>`;

export const verifyEmail = (to: string, url: string): Mail => ({
  to, subject: "Verify your email for Buddy",
  text: `Confirm your email to start trading with Buddy:\n${url}\n\nThe link works for 24 hours. If you didn't sign up, ignore this email.`,
  html: wrap("Verify your email", "Confirm your email to start trading with Buddy. The link works for 24 hours.", url, "Verify email"),
});

export const resetPassword = (to: string, url: string): Mail => ({
  to, subject: "Reset your Buddy password",
  text: `Set a new password for Buddy:\n${url}\n\nThe link works for 1 hour. If you didn't ask for this, ignore this email.`,
  html: wrap("Reset your password", "Set a new password for Buddy. The link works for 1 hour.", url, "Set new password"),
});
