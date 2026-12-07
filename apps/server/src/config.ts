import { z } from "zod";

// Every variable is optional: Buddy must start with no .env at all.
const schema = z.object({
  PORT: z.coerce.number().default(3000),
  HOST: z.string().default("0.0.0.0"),
  PUBLIC_URL: z.string().default("http://localhost:3000"),
  KITE_API_KEY: z.string().optional(),
  KITE_API_SECRET: z.string().optional(),
  REGISTERED_STATIC_IPS: z.string().optional(),
  ALLOW_LIVE: z.string().optional().transform((v) => v === "true"),
  ANTHROPIC_API_KEY: z.string().optional(),
  CLAUDE_MODEL: z.string().default("claude-haiku-4-5"),
  WHISPER_URL: z.string().default("http://localhost:8080"),
  OPENAI_API_KEY: z.string().optional(),
  OPENAI_BASE_URL: z.string().default("https://api.openai.com/v1"),
  OPENAI_STT_MODEL: z.string().default("whisper-1"),
  BUDDY_DATA_DIR: z.string().default("./data"),
  WEB_DIST: z.string().optional(),
  /** The accounts backend (apps/accounts). When set, Buddy asks the user to log in and keeps their data there. */
  ACCOUNTS_URL: z.string().optional(),
  /** Extra browser origins allowed to call this server (comma-separated), e.g. the Vite dev server. */
  ALLOWED_ORIGINS: z.string().optional(),
});

const PLACEHOLDER = /^(your_|placeholder|changeme|claude-haiku-model-id$)/i;

/** Treat empty strings and the placeholders from .env.example as "not set". */
function clean(env: NodeJS.ProcessEnv): Record<string, string | undefined> {
  const out: Record<string, string | undefined> = {};
  for (const [k, v] of Object.entries(env)) out[k] = v === undefined || v.trim() === "" || PLACEHOLDER.test(v.trim()) ? undefined : v.trim();
  return out;
}

export type Config = z.infer<typeof schema> & { staticIps: string[] };

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const parsed = schema.parse(clean(env));
  return { ...parsed, staticIps: (parsed.REGISTERED_STATIC_IPS ?? "").split(",").map((s) => s.trim()).filter(Boolean) };
}
