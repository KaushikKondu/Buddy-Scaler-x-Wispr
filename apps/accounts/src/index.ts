import { buildAccountsApp } from "./app.js";

// On a host (Render), the embedded database needs ~900 MB and is wiped on every restart: insist on real Postgres.
if (process.env.RENDER && !process.env.DATABASE_URL?.trim()) {
  console.error("DATABASE_URL is not set. Add your Postgres (Neon) connection string in the service's Environment settings and redeploy.");
  process.exit(1);
}

const { app, config } = await buildAccountsApp();
await app.listen({ port: config.ACCOUNTS_PORT, host: config.ACCOUNTS_HOST });
