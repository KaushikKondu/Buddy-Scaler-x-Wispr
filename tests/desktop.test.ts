import { describe, expect, it } from "vitest";
import { DESKTOP_PORT, engineEnv } from "../apps/desktop/src/engine-env.js";
import { loadConfig } from "../apps/server/src/config.js";

describe("desktop engine environment", () => {
  const paths = { dataDir: "/tmp/buddy-user-data", webDist: "/tmp/buddy-web" };

  it("always binds 127.0.0.1, even if the user's environment says otherwise", () => {
    const cfg = loadConfig(engineEnv({ HOST: "0.0.0.0", PORT: "3000" }, paths));
    expect(cfg.HOST).toBe("127.0.0.1");
    expect(cfg.PORT).toBe(DESKTOP_PORT);
  });

  it("uses the fixed port the Kite redirect URL needs, and the app's own data folder", () => {
    const cfg = loadConfig(engineEnv({ BUDDY_DATA_DIR: "./data" }, paths));
    expect(cfg.PUBLIC_URL).toBe("http://127.0.0.1:47321");
    expect(cfg.BUDDY_DATA_DIR).toBe(paths.dataDir);
    expect(cfg.WEB_DIST).toBe(paths.webDist);
  });

  it("starts with no keys: nothing is invented, ALLOW_LIVE stays off", () => {
    const cfg = loadConfig(engineEnv({}, paths));
    expect(cfg.KITE_API_KEY).toBeUndefined();
    expect(cfg.ANTHROPIC_API_KEY).toBeUndefined();
    expect(cfg.ALLOW_LIVE).toBe(false);
  });
});
