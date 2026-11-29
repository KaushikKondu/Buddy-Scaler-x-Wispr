import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

/**
 * Keys pasted into the setup wizard are stored AES-256-GCM encrypted in the data volume.
 * They are only ever decrypted inside the server and never sent to the browser.
 */
export class SecretStore {
  private key: Buffer;
  private file: string;
  private values: Record<string, string> = {};

  constructor(dataDir: string) {
    mkdirSync(dataDir, { recursive: true });
    const keyFile = join(dataDir, ".key");
    if (process.env.BUDDY_SECRET) this.key = Buffer.from(process.env.BUDDY_SECRET.padEnd(32, "0").slice(0, 32));
    else if (existsSync(keyFile)) this.key = readFileSync(keyFile);
    else { this.key = randomBytes(32); writeFileSync(keyFile, this.key, { mode: 0o600 }); }
    this.file = join(dataDir, "secrets.enc");
    if (existsSync(this.file)) {
      try { this.values = JSON.parse(this.decrypt(readFileSync(this.file, "utf8"))); } catch { this.values = {}; }
    }
  }

  private encrypt(text: string): string {
    const iv = randomBytes(12);
    const c = createCipheriv("aes-256-gcm", this.key, iv);
    const data = Buffer.concat([c.update(text, "utf8"), c.final()]);
    return [iv, c.getAuthTag(), data].map((b) => b.toString("base64")).join(".");
  }

  private decrypt(blob: string): string {
    const [iv, tag, data] = blob.split(".").map((s) => Buffer.from(s, "base64"));
    const d = createDecipheriv("aes-256-gcm", this.key, iv!);
    d.setAuthTag(tag!);
    return Buffer.concat([d.update(data!), d.final()]).toString("utf8");
  }

  get(name: string): string | undefined { return this.values[name]; }

  set(name: string, value: string | undefined) {
    if (value === undefined || value === "") delete this.values[name];
    else this.values[name] = value;
    writeFileSync(this.file, this.encrypt(JSON.stringify(this.values)), { mode: 0o600 });
  }
}
