// Read-only view of Claude Code settings that Switchboard reports on.
import fs from "node:fs";
import path from "node:path";
import { claudeDir } from "./paths.js";

export type Retention = { days: number; isDefault: boolean };

export function retention(): Retention {
  try {
    const s = JSON.parse(fs.readFileSync(path.join(claudeDir(), "settings.json"), "utf8")) as { cleanupPeriodDays?: unknown };
    if (typeof s.cleanupPeriodDays === "number" && s.cleanupPeriodDays >= 1) return { days: s.cleanupPeriodDays, isDefault: false };
  } catch {}
  return { days: 30, isDefault: true };
}
