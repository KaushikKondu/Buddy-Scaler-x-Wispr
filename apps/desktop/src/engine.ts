/**
 * The Buddy engine, run in an Electron utilityProcess (a separate Node process, so a busy engine never freezes the window).
 * It is the same Fastify app as `pnpm start` (apps/server), built with buildApp() and served on 127.0.0.1 only.
 * The main process passes the environment (see engine-env.ts) and waits for { type: "ready" }.
 *
 * It can also run under plain Node (`node dist/engine.mjs`) for smoke tests: then there is no parentPort.
 */
import { buildApp } from "../../server/src/app.js";
import { loadConfig } from "../../server/src/config.js";

type ParentPort = { postMessage: (m: unknown) => void; on: (ev: "message", cb: (e: { data: unknown }) => void) => void };
const parent = (process as unknown as { parentPort?: ParentPort }).parentPort;

/**
 * The per-launch secret every /api and /ws request must carry (see apps/server/src/local-auth.ts).
 * Electron hands it over the private parent port, never in the environment (other programs can read that).
 * Under plain Node (smoke tests) it comes from BUDDY_DESKTOP_TOKEN.
 */
function receiveToken(): Promise<string> {
  if (!parent) {
    const t = process.env.BUDDY_DESKTOP_TOKEN;
    return t ? Promise.resolve(t) : Promise.reject(new Error("BUDDY_DESKTOP_TOKEN is required when the engine runs outside Electron"));
  }
  return new Promise((resolve) => parent.on("message", (e) => {
    const m = e.data as { type?: string; token?: string };
    if (m?.type === "auth" && typeof m.token === "string") resolve(m.token);
  }));
}

async function main() {
  const cfg = loadConfig(process.env);
  if (cfg.HOST !== "127.0.0.1") throw new Error(`Desktop engine must bind 127.0.0.1, got ${cfg.HOST}`);
  const token = await receiveToken();
  const { app } = await buildApp({ config: cfg, localAuth: { token, origin: `http://${cfg.HOST}:${cfg.PORT}` } });
  await app.listen({ port: cfg.PORT, host: cfg.HOST });
  app.log.info(`Buddy engine on http://${cfg.HOST}:${cfg.PORT}`);
  parent?.postMessage({ type: "ready", port: cfg.PORT });

  const stop = () => { void app.close().finally(() => process.exit(0)); };
  parent?.on("message", (e) => { if ((e.data as { type?: string })?.type === "stop") stop(); });
  for (const sig of ["SIGINT", "SIGTERM"] as const) process.on(sig, stop);
}

main().catch((err: Error) => {
  // EADDRINUSE most often means another Buddy (or something else) already uses the port.
  parent?.postMessage({ type: "error", code: (err as NodeJS.ErrnoException).code, message: err.message });
  console.error(err);
  process.exit(1);
});
