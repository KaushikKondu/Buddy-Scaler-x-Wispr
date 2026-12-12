// `npm run desktop` (repo root) or `npm run dev` (apps/desktop): build and open the Buddy desktop app.
// Plain Node + npm only, so it works without pnpm on the PATH:
//   1. builds the web UI (apps/web)          -> apps/web/dist
//   2. bundles the desktop app (build.mjs)   -> apps/desktop/dist
//   3. starts Electron and stays attached; Ctrl+C or closing the window quits both.
//      On macOS it is opened as its own app (see below); BUDDY_DEV_DIRECT=1 starts it straight from here instead.
import { spawn, spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";

const p = (rel) => fileURLToPath(new URL(rel, import.meta.url));
const desktop = p("..");
const web = p("../../web");
const npm = process.platform === "win32" ? "npm.cmd" : "npm";

function step(label, cmd, args, cwd) {
  console.log(`\n▶ ${label}`);
  const r = spawnSync(cmd, args, { cwd, stdio: "inherit", shell: process.platform === "win32" });
  if (r.status !== 0) {
    console.error(`\n✗ ${label} failed (exit ${r.status ?? r.signal}).`);
    if (r.error?.code === "ENOENT") console.error(`  ${cmd} was not found on your PATH.`);
    process.exit(r.status ?? 1);
  }
}

if (!process.argv.includes("--skip-web")) step("Building the web UI", npm, ["run", "build", "--silent"], web);
step("Bundling the desktop app", process.execPath, [p("./build.mjs")], desktop);
if (!existsSync(p("../vendor/whisper/bin/whisper-server")) || !existsSync(p("../vendor/whisper/models/ggml-small-q5_1.bin"))) {
  console.warn("\n! Local speech-to-text isn't built yet, so voice will be off (typing still works).");
  console.warn("  Build it once with: npm run whisper --prefix apps/desktop   (needs cmake: brew install cmake)");
}

// The push-to-talk key helper (Swift). Built once; without it Buddy runs, just without the talk key.
if (!existsSync(p("../vendor/keys/buddy-keys"))) {
  const r = spawnSync("bash", [p("./build-keys.sh")], { cwd: desktop, stdio: "inherit" });
  if (r.status !== 0) console.warn("\n! The push-to-talk key helper didn't build (needs Xcode Command Line Tools: xcode-select --install). The talk key is off.");
}

// The electron package exports the path of its downloaded binary.
const require = createRequire(import.meta.url);
let electron;
try { electron = require("electron"); } catch {
  console.error("\n✗ Electron is not installed. Run the install once from the repo root (corepack pnpm install).");
  process.exit(1);
}

console.log("\n▶ Starting Buddy (engine on http://127.0.0.1:47321)\n");

if (process.platform === "darwin" && !process.env.BUDDY_DEV_DIRECT) {
  // macOS: start Electron through Launch Services (`open`), so it is its own app to the system. Started straight
  // from this script, macOS would hold the terminal app (iTerm, Terminal, VS Code) responsible for it and its
  // push-to-talk key helper: Input Monitoring would never prompt, and granting it would grant the terminal.
  // The permission prompt then names "Electron" (the development build); the installed app is "Buddy".
  const appBundle = electron.replace(/\/Contents\/MacOS\/[^/]+$/, "");
  const binary = electron;
  const log = join(mkdtempSync(join(tmpdir(), "buddy-dev-")), "electron.log");
  writeFileSync(log, "");
  // Only Buddy's own settings are passed on (open puts them on its command line, so never keys or tokens).
  const env = Object.entries(process.env).filter(([k]) => /^(BUDDY_|ALLOW_LIVE$|NODE_ENV$)/.test(k)).flatMap(([k, v]) => ["--env", `${k}=${v}`]);
  const opened = spawn("open", ["-n", "-W", "-a", appBundle, ...env, "--stdout", log, "--stderr", log, "--args", desktop], { stdio: "inherit" });
  const tail = spawn("tail", ["-n", "+1", "-f", log], { stdio: ["ignore", "inherit", "inherit"] });
  const quitApp = () => spawnSync("pkill", ["-TERM", "-f", `${binary} ${desktop}`]);
  for (const sig of ["SIGINT", "SIGTERM", "SIGHUP"]) process.on(sig, () => { quitApp(); });
  opened.on("exit", (code) => { tail.kill(); process.exit(code ?? 0); });
} else {
  const child = spawn(electron, ["."], { cwd: desktop, stdio: "inherit" });
  for (const sig of ["SIGINT", "SIGTERM"]) process.on(sig, () => child.kill(sig));
  child.on("exit", (code, signal) => process.exit(code ?? (signal ? 0 : 1)));
}
