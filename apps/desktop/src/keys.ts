// The push-to-talk key helper (native/buddy-keys.swift), run as a child process. It reports modifier keys and
// "another key was pressed" as JSON lines; this file reads them and keeps the helper running.
import { spawn, type ChildProcess } from "node:child_process";
import type { TalkKeyName } from "@buddy/shared";

export type KeyHelperEvent =
  | { kind: "key"; key: TalkKeyName; down: boolean }
  | { kind: "chord" }
  | { kind: "permission"; state: "granted" | "denied" };

const KEYS: readonly string[] = ["leftOption", "rightOption", "leftCommand", "rightCommand", "leftControl", "rightControl", "leftShift", "rightShift", "fn"];

/** One line of the helper's output, or null for anything that isn't exactly one of its messages. */
export function parseKeyLine(line: string): KeyHelperEvent | null {
  let m: unknown;
  try { m = JSON.parse(line); } catch { return null; }
  if (!m || typeof m !== "object" || Array.isArray(m)) return null;
  const o = m as Record<string, unknown>;
  if (typeof o.key === "string" && KEYS.includes(o.key) && typeof o.down === "boolean") return { kind: "key", key: o.key as TalkKeyName, down: o.down };
  if (o.chord === true) return { kind: "chord" };
  if (o.permission === "granted" || o.permission === "denied") return { kind: "permission", state: o.permission };
  return null;
}

const BACKOFF_MS = [1000, 2000, 4000, 8000, 16000];
/** A helper that ran this long was healthy: its retries start over. */
const HEALTHY_MS = 60_000;

/**
 * Starts the helper and restarts it if it dies (up to 5 times in a row, backing off; a run of a minute or more
 * resets that). `onGone` runs on every exit, so a hold in progress is cancelled rather than left hanging;
 * `onGiveUp` runs once it stops retrying. The helper quits by itself when its stdin closes.
 */
export function startKeyHelper(
  bin: string, on: (e: KeyHelperEvent) => void, onGone: () => void,
  opts: { backoffMs?: number[]; healthyMs?: number; onGiveUp?: () => void } = {},
): { stop(): void } {
  const backoff = opts.backoffMs ?? BACKOFF_MS;
  const healthyMs = opts.healthyMs ?? HEALTHY_MS;
  let child: ChildProcess | null = null;
  let stopped = false;
  let restarts = 0;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const run = () => {
    const startedAt = Date.now();
    const c = spawn(bin, [], { stdio: ["pipe", "pipe", "ignore"] });
    child = c;
    let buf = "";
    c.stdout?.on("data", (d: Buffer) => {
      buf += d.toString();
      let i: number;
      while ((i = buf.indexOf("\n")) >= 0) {
        const e = parseKeyLine(buf.slice(0, i));
        buf = buf.slice(i + 1);
        if (e) on(e);
      }
    });
    let ended = false;
    // A helper that can't start (missing, not executable) gets only "error"; one that ran gets "exit".
    const onEnd = () => {
      if (ended) return;
      ended = true;
      child = null;
      onGone();
      if (stopped) return;
      if (Date.now() - startedAt >= healthyMs) restarts = 0;
      if (restarts >= backoff.length) { opts.onGiveUp?.(); return; }
      timer = setTimeout(run, backoff[restarts++]);
    };
    c.on("error", onEnd);
    c.on("exit", onEnd);
  };
  run();
  return { stop() { stopped = true; clearTimeout(timer); child?.stdin?.end(); child?.kill(); } };
}
