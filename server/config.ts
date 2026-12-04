// Switchboard settings, in ~/.switchboard/config.json. Unknown keys are kept.
import fs from "node:fs";
import path from "node:path";
import { dataDir } from "./paths.js";

export type ProjectMeta = { alias?: string; section?: string; hidden?: boolean; /** Turn off "ask, don't guess" for this project. */ askOff?: boolean };

/** Several folders in one session: claude starts in `primary`, the rest are --add-dir. */
export type Group = { id: string; name: string; alias?: string; primary: string; dirs: string[]; section?: string };

export type Config = {
  /** End a live session that has waited for input this long. 0 turns it off. */
  idleMinutes: number;
  maxLive: number;
  /** Per project key. */
  projects: Record<string, ProjectMeta>;
  /** Folders added by hand that may have no sessions yet. */
  folders: string[];
  groups: Group[];
  /** Which group a session belongs to. Group sessions are stored under the primary folder. */
  sessionGroups: Record<string, string>;
  /** Workspace routing to a project with no live session: resume its latest session if newer than this, else start one. */
  resumeWithinHours: number;
  /** Added to the system prompt of sessions Switchboard starts, unless a project turns it off. */
  askDontGuess: boolean;
  askText: string;
  /** Pre-send hints the user muted. */
  mutedChecks: string[];
  tips: boolean;
  dismissedTips: string[];
  /** Context window by model-name substring; first match wins, "default" last. */
  contextWindows: Record<string, number>;
  [k: string]: unknown;
};

export const DEFAULT_ASK_TEXT =
  "If my request is ambiguous or missing information you need, ask me concise clarifying questions before making changes. Do not guess at requirements.";

const DEFAULTS: Config = {
  idleMinutes: 20,
  maxLive: 6,
  projects: {},
  folders: [],
  groups: [],
  sessionGroups: {},
  resumeWithinHours: 24,
  askDontGuess: true,
  askText: "",
  mutedChecks: [],
  tips: true,
  dismissedTips: [],
  contextWindows: { opus: 1_000_000, sonnet: 1_000_000, haiku: 200_000, default: 200_000 },
};

/** Settings the browser may change, with their checks. */
export const EDITABLE: Record<string, (v: unknown) => boolean> = {
  idleMinutes: (v) => typeof v === "number" && v >= 0 && v <= 24 * 60,
  maxLive: (v) => typeof v === "number" && Number.isInteger(v) && v >= 1 && v <= 20,
  resumeWithinHours: (v) => typeof v === "number" && v >= 0 && v <= 24 * 30,
  askDontGuess: (v) => typeof v === "boolean",
  askText: (v) => typeof v === "string" && v.length <= 2000,
  mutedChecks: (v) => Array.isArray(v) && v.every((x) => typeof x === "string"),
  tips: (v) => typeof v === "boolean",
  dismissedTips: (v) => Array.isArray(v) && v.every((x) => typeof x === "string"),
  contextWindows: (v) => !!v && typeof v === "object" && Object.values(v as object).every((n) => typeof n === "number" && n > 1000),
};

const file = () => path.join(dataDir(), "config.json");

export function loadConfig(): Config {
  try {
    const raw = JSON.parse(fs.readFileSync(file(), "utf8")) as Partial<Config>;
    return { ...structuredClone(DEFAULTS), ...raw };
  } catch {
    return structuredClone(DEFAULTS);
  }
}

export function saveConfig(c: Config) {
  const tmp = file() + ".tmp";
  fs.writeFileSync(tmp, JSON.stringify(c, null, 2));
  fs.renameSync(tmp, file());
}

export const ALIAS = /^[a-z0-9][a-z0-9._-]{0,31}$/i;
