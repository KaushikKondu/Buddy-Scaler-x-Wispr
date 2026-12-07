import nodemailer from "nodemailer";
import type { AccountsConfig } from "./config.js";

export interface Mail { to: string; subject: string; text: string; html: string }
export interface Mailer { mode: "smtp" | "log"; send(m: Mail): Promise<void>; /** Last messages, for tests and the dev log. */ outbox: Mail[] }

/**
 * Sends through any SMTP server with Nodemailer (open source); Gmail works with an app password
 * (SMTP_HOST=smtp.gmail.com, SMTP_PORT=465). With no SMTP settings, emails are printed to the log instead.
 */
export function createMailer(cfg: AccountsConfig, log: (msg: string) => void): Mailer {
  const outbox: Mail[] = [];
  const keep = (m: Mail) => { outbox.push(m); if (outbox.length > 50) outbox.shift(); };
  if (!cfg.SMTP_HOST || !cfg.SMTP_USER || !cfg.SMTP_PASSWORD) {
    return { mode: "log", outbox, send: async (m) => { keep(m); log(`[email not sent: SMTP not configured] to=${m.to} subject="${m.subject}"\n${m.text}`); } };
  }
  const transport = nodemailer.createTransport({
    host: cfg.SMTP_HOST, port: cfg.SMTP_PORT, secure: cfg.SMTP_PORT === 465,
    auth: { user: cfg.SMTP_USER, pass: cfg.SMTP_PASSWORD },
  });
  const from = cfg.EMAIL_FROM ?? `Buddy <${cfg.SMTP_USER}>`;
  return { mode: "smtp", outbox, send: async (m) => { keep(m); await transport.sendMail({ from, ...m }); } };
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
