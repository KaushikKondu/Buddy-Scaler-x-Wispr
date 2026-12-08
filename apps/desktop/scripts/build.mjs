// Bundles the desktop app with esbuild (the same tool apps/server uses):
//   dist/main.js    Electron main process
//   dist/engine.mjs the engine (apps/server + packages, and all their npm deps) as one file
// Everything is bundled, so the packaged app needs no node_modules.
import { build } from "esbuild";
import { fileURLToPath } from "node:url";

const p = (rel) => fileURLToPath(new URL(rel, import.meta.url));
const alias = {
  "@buddy/shared": p("../../../packages/shared/src/index.ts"),
  "@buddy/nlu": p("../../../packages/nlu/src/index.ts"),
  "@buddy/risk": p("../../../packages/risk/src/index.ts"),
  "@buddy/broker": p("../../../packages/broker/src/index.ts"),
  "@buddy/brokers": p("../../../packages/brokers/src/index.ts"),
};
// The accounts backend the app signs in to, baked in at build time (BUDDY_ACCOUNTS_URL=https://… npm run dist).
const accountsUrl = process.env.BUDDY_ACCOUNTS_URL ?? "";
// Bundled CommonJS deps (fastify, ws, ...) call require(); give the ESM bundle a real one.
const requireShim = "import { createRequire as __cr } from 'node:module'; const require = __cr(import.meta.url);";
const common = { bundle: true, platform: "node", format: "esm", target: "node22", alias, sourcemap: true, logLevel: "info" };

await Promise.all([
  build({ ...common, entryPoints: [p("../src/main.ts")], outfile: p("../dist/main.js"), external: ["electron"],
    define: { __BUDDY_ACCOUNTS_URL__: JSON.stringify(accountsUrl) } }),
  build({ ...common, entryPoints: [p("../src/engine.ts")], outfile: p("../dist/engine.mjs"), banner: { js: requireShim } }),
]);
