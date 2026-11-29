// Copies the Silero VAD model, its audio worklet and the onnxruntime wasm files into public/
// so the app works offline and never depends on a CDN.
import { createRequire } from "node:module";
import { copyFileSync, mkdirSync, readdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const out = join(here, "..", "public", "vad");
mkdirSync(out, { recursive: true });
const require = createRequire(import.meta.url);
const vadDist = dirname(require.resolve("@ricky0123/vad-web"));
for (const f of ["silero_vad_v5.onnx", "silero_vad_legacy.onnx", "vad.worklet.bundle.min.js"]) copyFileSync(join(vadDist, f), join(out, f));
const vadRequire = createRequire(join(vadDist, "index.js"));
const ortDist = dirname(vadRequire.resolve("onnxruntime-web"));
for (const f of readdirSync(ortDist).filter((f) => f.endsWith(".wasm"))) copyFileSync(join(ortDist, f), join(out, f));
console.log(`VAD assets copied to ${out}`);
