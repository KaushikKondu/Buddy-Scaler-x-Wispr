// Encryption for broker credentials at rest: AES-256-GCM, one random IV per value, with the owning user and
// connection bound in as associated data, so a ciphertext copied into another user's row does not decrypt.
import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";

export interface KeyRing {
  /** Version used for new encryptions. */
  current: number;
  /** All known keys by version (32 bytes each), so old rows still decrypt after a rotation. */
  keys: Map<number, Buffer>;
}

/** Parses BUDDY_MASTER_KEY: either one base64/hex key, or "1:<key>,2:<key>" for rotation (highest = current). */
export function keyRingFrom(value: string): KeyRing {
  const parts = value.split(",").map((p) => p.trim()).filter(Boolean);
  const keys = new Map<number, Buffer>();
  for (const [i, part] of parts.entries()) {
    const m = part.match(/^(\d+):(.+)$/);
    const version = m ? Number(m[1]) : i + 1;
    const key = decodeKey(m ? m[2]! : part);
    keys.set(version, key);
  }
  if (!keys.size) throw new Error("BUDDY_MASTER_KEY is empty");
  return { current: Math.max(...keys.keys()), keys };
}

function decodeKey(s: string): Buffer {
  const b = /^[0-9a-f]{64}$/i.test(s) ? Buffer.from(s, "hex") : Buffer.from(s, "base64");
  if (b.length !== 32) throw new Error("BUDDY_MASTER_KEY must be 32 bytes (64 hex characters or base64)");
  return b;
}

/** A fresh random key, base64. */
export const newMasterKey = () => randomBytes(32).toString("base64");

/** Encrypts `plain`; returns "v<version>.<iv>.<tag>.<ciphertext>" (base64url parts). */
export function seal(ring: KeyRing, plain: string, context: string): string {
  const key = ring.keys.get(ring.current)!;
  const iv = randomBytes(12);
  const c = createCipheriv("aes-256-gcm", key, iv);
  c.setAAD(Buffer.from(context));
  const body = Buffer.concat([c.update(plain, "utf8"), c.final()]);
  return [`v${ring.current}`, iv.toString("base64url"), c.getAuthTag().toString("base64url"), body.toString("base64url")].join(".");
}

/** Decrypts a value made by `seal` with the same context; throws if the key, context or data don't match. */
export function open(ring: KeyRing, sealed: string, context: string): string {
  const [v, iv, tag, body] = sealed.split(".");
  const key = ring.keys.get(Number(v?.slice(1)));
  if (!key || !iv || !tag || body === undefined) throw new Error("Unreadable or unknown-key ciphertext");
  const d = createDecipheriv("aes-256-gcm", key, Buffer.from(iv, "base64url"));
  d.setAAD(Buffer.from(context));
  d.setAuthTag(Buffer.from(tag, "base64url"));
  return Buffer.concat([d.update(Buffer.from(body, "base64url")), d.final()]).toString("utf8");
}

/** Shows only the ends of a key: "abcd…wxyz". */
export const mask = (s: string) => (s.length <= 8 ? "••••" : `${s.slice(0, 4)}…${s.slice(-4)}`);
