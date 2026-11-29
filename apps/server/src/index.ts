import { buildApp } from "./app.js";
import { loadConfig } from "./config.js";

const cfg = loadConfig();
const { app } = await buildApp({ config: cfg });
await app.listen({ port: cfg.PORT, host: cfg.HOST });
app.log.info(`Buddy is running on http://localhost:${cfg.PORT}`);

for (const sig of ["SIGINT", "SIGTERM"] as const) process.on(sig, () => { void app.close().then(() => process.exit(0)); });
