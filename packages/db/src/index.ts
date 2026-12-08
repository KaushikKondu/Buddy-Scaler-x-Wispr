import { fileURLToPath } from "node:url";
import { existsSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { drizzle as drizzlePg } from "drizzle-orm/postgres-js";
import { migrate as migratePg } from "drizzle-orm/postgres-js/migrator";
import { drizzle as drizzleLite } from "drizzle-orm/pglite";
import { migrate as migrateLite } from "drizzle-orm/pglite/migrator";
import postgres from "postgres";
import { PGlite } from "@electric-sql/pglite";
import * as schema from "./schema.js";

export * from "./schema.js";
export { schema };
export type Db = ReturnType<typeof drizzlePg<typeof schema>>;

/** Where the SQL migrations live: next to this package in development, next to the bundle once built. */
function migrationsFolder(): string {
  const candidates = [process.env.BUDDY_MIGRATIONS_DIR, fileURLToPath(new URL("../migrations", import.meta.url)), fileURLToPath(new URL("./migrations", import.meta.url))];
  const found = candidates.find((p) => p && existsSync(join(p, "meta", "_journal.json")));
  if (!found) throw new Error("Database migrations not found. Set BUDDY_MIGRATIONS_DIR.");
  return found;
}

/**
 * Opens the database and brings it up to date.
 * - DATABASE_URL set (Neon, Render, docker-compose Postgres): a real Postgres server.
 * - Not set: an embedded Postgres (PGlite) in `dataDir`, or in memory for tests, so Buddy starts with no setup.
 */
/**
 * Connection strings copied from Neon (and some other hosts) end in `channel_binding=require`, a libpq option that
 * postgres-js would send to the server as a setting, which fails ("unrecognized configuration parameter").
 * postgres-js already uses SCRAM authentication and TLS (sslmode stays), so the option is dropped.
 */
export function cleanDatabaseUrl(url: string): string {
  // Copied from a .env file it may still carry quotes: DATABASE_URL="postgresql://…"
  url = url.trim().replace(/^(['"])(.*)\1$/, "$2");
  try {
    const u = new URL(url);
    u.searchParams.delete("channel_binding");
    return u.toString();
  } catch { return url; }
}

export async function openDb(opts: { url?: string; dataDir?: string } = {}): Promise<{ db: Db; kind: "postgres" | "embedded"; close: () => Promise<void> }> {
  if (opts.url) {
    const client = postgres(cleanDatabaseUrl(opts.url), { max: 5, prepare: false });
    const db = drizzlePg(client, { schema });
    await migratePg(db, { migrationsFolder: migrationsFolder() });
    return { db, kind: "postgres", close: () => client.end() };
  }
  if (opts.dataDir) mkdirSync(opts.dataDir, { recursive: true });
  const client = new PGlite(opts.dataDir);
  const db = drizzleLite(client, { schema });
  await migrateLite(db, { migrationsFolder: migrationsFolder() });
  // Same query API as postgres-js for everything Buddy uses.
  return { db: db as unknown as Db, kind: "embedded", close: () => client.close() };
}
