// Sends a WAV file to the running engine over /ws exactly like the mic does, and prints the transcript and replies.
// Usage: node scripts/voice-check.mjs <file.wav> [ws://127.0.0.1:47321/ws]
import { readFileSync } from "node:fs";
const [file, url = "ws://127.0.0.1:47321/ws"] = process.argv.slice(2);
const ws = new WebSocket(url);
const out = { transcript: null, replies: [] };
const done = (code) => { console.log(JSON.stringify(out)); ws.close(); process.exit(code); };
ws.addEventListener("open", () => ws.send(JSON.stringify({ type: "audio", wavBase64: readFileSync(file).toString("base64") })));
ws.addEventListener("message", (m) => {
  const msg = JSON.parse(m.data);
  if (msg.type === "transcript") out.transcript = msg.text;
  if (msg.type === "reply") { out.replies.push(msg.text); done(0); }
});
ws.addEventListener("error", () => done(1));
setTimeout(() => done(2), 20000);
