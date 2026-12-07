// Sends a WAV file to the running engine over /ws exactly like the mic does, and prints the transcript and replies.
// Usage: BUDDY_DESKTOP_TOKEN=<secret> node scripts/voice-check.mjs <file.wav> [ws://127.0.0.1:47321/ws]
// Sends the desktop secret as Buddy's window does (cookie + own Origin).
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
// `ws` comes with @fastify/websocket (a server dependency); resolve it from there.
const fromServer = createRequire(new URL("../apps/server/package.json", import.meta.url));
const WebSocket = createRequire(fromServer.resolve("@fastify/websocket"))("ws");
const [file, url = "ws://127.0.0.1:47321/ws"] = process.argv.slice(2);
const origin = url.replace(/^ws/, "http").replace(/\/ws$/, "");
const ws = new WebSocket(url, { headers: { origin, cookie: `buddy_desktop=${process.env.BUDDY_DESKTOP_TOKEN ?? ""}` } });
const out = { transcript: null, replies: [] };
const done = (code) => { console.log(JSON.stringify(out)); ws.close(); process.exit(code); };
ws.on("open", () => ws.send(JSON.stringify({ type: "audio", wavBase64: readFileSync(file).toString("base64") })));
ws.on("message", (data) => {
  const msg = JSON.parse(data.toString());
  if (msg.type === "transcript") out.transcript = msg.text;
  if (msg.type === "reply") { out.replies.push(msg.text); done(0); }
});
ws.on("error", () => done(1));
ws.on("unexpected-response", (req, res) => { req.destroy(); out.replies.push(`refused: ${res.statusCode}`); done(1); });
setTimeout(() => done(2), 20000);
