/**
 * The Buddy engine, run in an Electron utilityProcess (a separate Node process, so a busy engine never freezes the window).
 * It is the same Fastify app as `pnpm start` (apps/server), built with buildApp() and served on 127.0.0.1 only.
 * The main process passes the environment (see engine-env.ts) and waits for { type: "ready" }.
 *
 * It can also run under plain Node (`node dist/engine.mjs`) for smoke tests: then there is no parentPort.
 */
import { buildApp } from "../../server/src/app.js";
import { loadConfig } from "../../server/src/config.js";
import type { TokenStore } from "../../server/src/account.js";
import type { TalkKeyName } from "@buddy/shared";

type ParentPort = { postMessage: (m: unknown) => void; on: (ev: "message", cb: (e: { data: unknown }) => void) => void };
const parent = (process as unknown as { parentPort?: ParentPort }).parentPort;

/**
 * The per-launch secret every /api and /ws request must carry (see apps/server/src/local-auth.ts).
 * Electron hands it over the private parent port, never in the environment (other programs can read that).
 * Under plain Node (smoke tests) it comes from BUDDY_DESKTOP_TOKEN.
 */
function receiveToken(): Promise<{ token: string; accountToken?: string }> {
  if (!parent) {
    const t = process.env.BUDDY_DESKTOP_TOKEN;
    return t ? Promise.resolve({ token: t }) : Promise.reject(new Error("BUDDY_DESKTOP_TOKEN is required when the engine runs outside Electron"));
  }
  return new Promise((resolve) => parent.on("message", (e) => {
    const m = e.data as { type?: string; token?: string; accountToken?: string };
    if (m?.type === "auth" && typeof m.token === "string") resolve({ token: m.token, accountToken: typeof m.accountToken === "string" ? m.accountToken : undefined });
  }));
}

/**
 * The account session token lives in the macOS Keychain, which only the main process can reach (safeStorage).
 * The main process hands it over at start; changes (sign in, sign out) are sent back to be saved there.
 * Under plain Node there is no parent: the server's default store (encrypted file in the data folder) is used.
 */
function keychainStore(initial: string | undefined): TokenStore | undefined {
  if (!parent) return undefined;
  let current = initial;
  return {
    get: () => current,
    set: (t) => { current = t; parent.postMessage({ type: "account-token", token: t ?? null }); },
  };
}

async function main() {
  const cfg = loadConfig(process.env);
  if (cfg.HOST !== "127.0.0.1") throw new Error(`Desktop engine must bind 127.0.0.1, got ${cfg.HOST}`);
  // Inside the app, login is mandatory: never start without an account service (main.ts always passes one).
  if (parent && !cfg.ACCOUNTS_URL) throw new Error("ACCOUNTS_URL missing: the desktop app requires an account service");
  const { token, accountToken } = await receiveToken();
  const { app, completeGoogle, talk } = await buildApp({
    config: cfg,
    localAuth: { token, origin: `http://${cfg.HOST}:${cfg.PORT}` },
    tokenStore: keychainStore(accountToken),
    // Google sign-in happens in the system browser; the main process opens it (the engine has no shell access).
    openExternal: parent ? (url) => parent.postMessage({ type: "open-external", url }) : undefined,
    // The floating pill is the main process's window; the engine decides when it shows.
    onPill: parent ? (show, position) => parent.postMessage({ type: "pill", show, position }) : undefined,
    onPillSize: parent ? (width, height) => parent.postMessage({ type: "pill-size", width, height }) : undefined,
  });
  await app.listen({ port: cfg.PORT, host: cfg.HOST });
  app.log.info(`Buddy engine on http://${cfg.HOST}:${cfg.PORT}`);
  parent?.postMessage({ type: "ready", port: cfg.PORT });

  const stop = () => { void app.close().finally(() => process.exit(0)); };
  parent?.on("message", (e) => {
    const m = e.data as { type?: string; ott?: string; key?: TalkKeyName; down?: boolean; state?: "granted" | "denied" | "unavailable" };
    if (m?.type === "stop") stop();
    // Push-to-talk: what the key helper reports, relayed by the main process.
    if (m?.type === "key" && m.key && typeof m.down === "boolean") talk.keyEvent(m.key, m.down);
    if (m?.type === "chord") talk.chord();
    if (m?.type === "keys-gone") talk.helperGone();
    if (m?.type === "keys-permission" && (m.state === "granted" || m.state === "denied" || m.state === "unavailable")) talk.permission(m.state);
    // Google sign-in finished in the browser, which handed back buddy://auth?ott=… to the main process.
    if (m?.type === "google" && typeof m.ott === "string") {
      completeGoogle(m.ott).catch((err: Error) => app.log.warn({ err: err.message }, "Google sign-in could not be completed"));
    }
  });
  for (const sig of ["SIGINT", "SIGTERM"] as const) process.on(sig, stop);
}

main().catch((err: Error) => {
  // EADDRINUSE most often means another Buddy (or something else) already uses the port.
  parent?.postMessage({ type: "error", code: (err as NodeJS.ErrnoException).code, message: err.message });
  console.error(err);
  process.exit(1);
});
