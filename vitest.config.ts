import { defineConfig } from "vitest/config";
import { fileURLToPath } from "node:url";

const p = (rel: string) => fileURLToPath(new URL(rel, import.meta.url));

export default defineConfig({
  resolve: {
    alias: {
      "@buddy/shared": p("./packages/shared/src/index.ts"),
      "@buddy/nlu": p("./packages/nlu/src/index.ts"),
      "@buddy/risk": p("./packages/risk/src/index.ts"),
      "@buddy/broker": p("./packages/broker/src/index.ts"),
      "@buddy/brokers": p("./packages/brokers/src/index.ts"),
      "@buddy/db": p("./packages/db/src/index.ts"),
      "@buddy/crypto": p("./packages/crypto/src/index.ts"),
    },
  },
  test: { include: ["tests/**/*.test.ts"], testTimeout: 15000 },
});
