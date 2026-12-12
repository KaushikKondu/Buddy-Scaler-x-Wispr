import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { PillPosition, TalkKeyName } from "@buddy/shared";

/** Push-to-talk settings: per user, on this Mac only (they describe the machine: its keyboard, its permission). */
export interface TalkSettings { key: TalkKeyName; pill: boolean; position: PillPosition }
export const TALK_DEFAULTS: TalkSettings = { key: "leftOption", pill: true, position: "bottom" };
export const PILL_POSITIONS: readonly PillPosition[] = ["bottom", "top", "left", "right"];
export const TALK_KEYS: readonly TalkKeyName[] = ["leftOption", "rightOption", "leftCommand", "rightCommand", "leftControl", "rightControl", "leftShift", "rightShift", "fn"];

const FILE = "talk-settings.json";
const idOf = (userId: string | undefined) => userId ?? "local";

function readAll(dataDir: string): Record<string, Partial<TalkSettings>> {
  try { return JSON.parse(readFileSync(join(dataDir, FILE), "utf8")) as Record<string, Partial<TalkSettings>>; } catch { return {}; }
}

export function loadTalkSettings(dataDir: string, userId: string | undefined): TalkSettings {
  const s = readAll(dataDir)[idOf(userId)] ?? {};
  return {
    key: s.key && TALK_KEYS.includes(s.key) ? s.key : TALK_DEFAULTS.key,
    pill: typeof s.pill === "boolean" ? s.pill : TALK_DEFAULTS.pill,
    position: s.position && PILL_POSITIONS.includes(s.position) ? s.position : TALK_DEFAULTS.position,
  };
}

export function saveTalkSettings(dataDir: string, userId: string | undefined, s: TalkSettings): void {
  const all = readAll(dataDir);
  all[idOf(userId)] = s;
  mkdirSync(dataDir, { recursive: true });
  writeFileSync(join(dataDir, FILE), JSON.stringify(all, null, 2), { mode: 0o600 });
}
