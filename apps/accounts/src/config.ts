import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { randomBytes } from "node:crypto";
import { z } from "zod";
import { newMasterKey } from "@buddy/crypto";

// Every setting is optional: the accounts service starts with nothing set (embedded database, emails printed
// to the log, Google sign-in hidden). Placeholders from .env.example count as "not set".
const schema = z.object({
  ACCOUNTS_PORT: z.coerce.number().default(4000),
  ACCOUNTS_HOST: z.string().default("0.0.0.0"),
  /** Where this service is reachable; used in email links and Google's redirect. Separate names from the Buddy server's settings. */
  ACCOUNTS_PUBLIC_URL: z.string().default("http://localhost:4000"),
  DATABASE_URL: z.string().optional(),
  BUDDY_DATA_DIR: z.string().default("./data"),
  AUTH_SECRET: z.string().optional(),
  BUDDY_MASTER_KEY: z.string().optional(),
  SMTP_HOST: z.string().optional(),
  SMTP_PORT: z.coerce.number().default(465),
  SMTP_USER: z.string().optional(),
  SMTP_PASSWORD: z.string().optional(),
  EMAIL_FROM: z.string().optional(),
  GOOGLE_CLIENT_ID: z.string().optional(),
  GOOGLE_CLIENT_SECRET: z.string().optional(),
  /** Custom URL scheme the desktop app registers; Google sign-in hands the user back to buddy://auth. */
  APP_SCHEME: z.string().default("buddy"),
});

const PLACEHOLDER = /^(your_|placeholder|changeme)/i;

export type AccountsConfig = z.infer<typeof schema> & { authSecret: string; masterKey: string; generated: string[] };

export function loadAccountsConfig(env: NodeJS.ProcessEnv = process.env): AccountsConfig {
  const clean: Record<string, string | undefined> = {};
  for (const [k, v] of Object.entries(env)) clean[k] = v === undefined || v.trim() === "" || PLACEHOLDER.test(v.trim()) ? undefined : v.trim();
  // On Render the service's own address is provided as RENDER_EXTERNAL_URL.
  if (!clean.ACCOUNTS_PUBLIC_URL && clean.RENDER_EXTERNAL_URL) clean.ACCOUNTS_PUBLIC_URL = clean.RENDER_EXTERNAL_URL;
  if (!clean.ACCOUNTS_PORT && clean.RENDER && clean.PORT) clean.ACCOUNTS_PORT = clean.PORT;
  const c = schema.parse(clean);
  // Secrets not given are generated once and kept in the data folder, so sessions and stored broker
  // credentials survive restarts. Real hosting should set them explicitly.
  const generated: string[] = [];
  let saved: Record<string, string> = {};
  const file = join(c.BUDDY_DATA_DIR, "generated-secrets.json");
  if (!c.AUTH_SECRET || !c.BUDDY_MASTER_KEY) {
    mkdirSync(c.BUDDY_DATA_DIR, { recursive: true });
    if (existsSync(file)) saved = JSON.parse(readFileSync(file, "utf8"));
    if (!c.AUTH_SECRET && !saved.AUTH_SECRET) { saved.AUTH_SECRET = randomBytes(32).toString("base64"); generated.push("AUTH_SECRET"); }
    if (!c.BUDDY_MASTER_KEY && !saved.BUDDY_MASTER_KEY) { saved.BUDDY_MASTER_KEY = newMasterKey(); generated.push("BUDDY_MASTER_KEY"); }
    if (generated.length) writeFileSync(file, JSON.stringify(saved, null, 2), { mode: 0o600 });
  }
  return { ...c, authSecret: c.AUTH_SECRET ?? saved.AUTH_SECRET!, masterKey: c.BUDDY_MASTER_KEY ?? saved.BUDDY_MASTER_KEY!, generated };
}
