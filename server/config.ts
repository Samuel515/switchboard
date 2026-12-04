// Switchboard settings, in ~/.switchboard/config.json. Unknown keys are kept.
import fs from "node:fs";
import path from "node:path";
import { dataDir } from "./paths.js";

export type Config = {
  /** End a live session that has waited for input this long. 0 turns it off. */
  idleMinutes: number;
  maxLive: number;
  [k: string]: unknown;
};

const DEFAULTS: Config = { idleMinutes: 20, maxLive: 6 };

const file = () => path.join(dataDir(), "config.json");

export function loadConfig(): Config {
  try {
    const raw = JSON.parse(fs.readFileSync(file(), "utf8")) as Partial<Config>;
    return { ...DEFAULTS, ...raw };
  } catch {
    return { ...DEFAULTS };
  }
}

export function saveConfig(c: Config) {
  const tmp = file() + ".tmp";
  fs.writeFileSync(tmp, JSON.stringify(c, null, 2));
  fs.renameSync(tmp, file());
}
