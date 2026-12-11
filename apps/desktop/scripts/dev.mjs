// `npm run desktop` (repo root) or `npm run dev` (apps/desktop): build and open the Buddy desktop app.
// Plain Node + npm only, so it works without pnpm on the PATH:
//   1. builds the web UI (apps/web)          -> apps/web/dist
//   2. bundles the desktop app (build.mjs)   -> apps/desktop/dist
//   3. starts Electron and stays attached; Ctrl+C or closing the window quits both.
import { spawn, spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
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
const child = spawn(electron, ["."], { cwd: desktop, stdio: "inherit" });
for (const sig of ["SIGINT", "SIGTERM"]) process.on(sig, () => child.kill(sig));
child.on("exit", (code, signal) => process.exit(code ?? (signal ? 0 : 1)));
