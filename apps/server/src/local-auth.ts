import { timingSafeEqual } from "node:crypto";
import type { FastifyInstance, FastifyRequest } from "fastify";

/**
 * Desktop-app lock (only active when buildApp gets `localAuth`; web mode is unaffected).
 *
 * The engine listens on 127.0.0.1, but every program on the Mac, and every web page open in any browser,
 * can still send requests to 127.0.0.1. So every /api and /ws request must carry the per-launch secret
 * that only Buddy's own window has (an HttpOnly cookie the Electron main process sets on that window).
 *
 * - Host must be exactly the engine's own address: blocks DNS rebinding (evil.com resolving to 127.0.0.1).
 * - Origin, when sent (browsers always send it on POST and WebSocket), must be the engine's own origin:
 *   blocks other sites, even ones that somehow guess the token.
 * - Static files (the UI bundle) stay public: they hold no data and the page must load to get going.
 */
export const DESKTOP_COOKIE = "buddy_desktop";

export interface LocalAuth { token: string; origin: string }

function cookieValue(header: string | undefined, name: string): string | undefined {
  for (const part of (header ?? "").split(";")) {
    const i = part.indexOf("=");
    if (i > 0 && part.slice(0, i).trim() === name) return part.slice(i + 1).trim();
  }
  return undefined;
}

function sameSecret(given: string | undefined, expected: string): boolean {
  if (!given) return false;
  const a = Buffer.from(given), b = Buffer.from(expected);
  return a.length === b.length && timingSafeEqual(a, b);
}

/** Why a request is refused, or null when it may proceed. Pure, for tests. */
export function localAuthDecision(req: Pick<FastifyRequest, "url" | "headers">, auth: LocalAuth): { status: 401 | 403; reason: string } | null {
  const host = new URL(auth.origin).host;
  if (req.headers.host !== host) return { status: 403, reason: "wrong host" };
  const path = req.url.split("?")[0] ?? "";
  const guarded = path === "/ws" || path.startsWith("/api/");
  if (!guarded) return null;
  const origin = req.headers.origin;
  if (origin !== undefined && origin !== auth.origin) return { status: 403, reason: "wrong origin" };
  if (!sameSecret(cookieValue(req.headers.cookie, DESKTOP_COOKIE), auth.token)) return { status: 401, reason: "not Buddy's window" };
  return null;
}

export function registerLocalAuth(app: FastifyInstance, auth: LocalAuth) {
  if (auth.token.length < 32) throw new Error("desktop token too short");
  app.addHook("onRequest", async (req, reply) => {
    const refused = localAuthDecision(req, auth);
    if (refused) {
      req.log.warn({ url: req.url.split("?")[0], reason: refused.reason }, "request refused (desktop lock)");
      // A refused WebSocket upgrade owns its raw socket outside the normal HTTP lifecycle, so it would stay
      // open forever (and keep the server from closing). End it once the refusal has been written.
      if ((req.headers.upgrade ?? "").toLowerCase() === "websocket") {
        const sock = req.raw.socket;
        reply.raw.once("finish", () => sock.destroySoon?.() ?? sock.end());
        setTimeout(() => { if (!sock.destroyed) sock.destroy(); }, 1000).unref();
      }
      return reply.code(refused.status).header("connection", "close").send({ error: refused.reason });
    }
  });
}
