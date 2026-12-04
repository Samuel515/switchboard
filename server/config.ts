// Switchboard settings, in ~/.switchboard/config.json. Unknown keys are kept.
import fs from "node:fs";
import path from "node:path";
import { dataDir } from "./paths.js";

export type ProjectMeta = { alias?: string; section?: string; hidden?: boolean };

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
  [k: string]: unknown;
};

const DEFAULTS: Config = { idleMinutes: 20, maxLive: 6, projects: {}, folders: [], groups: [], sessionGroups: {}, resumeWithinHours: 24 };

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
