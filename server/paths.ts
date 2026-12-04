import os from "node:os";
import path from "node:path";
import fs from "node:fs";

/** Claude Code's data folder. CLAUDE_CONFIG_DIR moves it. */
export const claudeDir = () => process.env.CLAUDE_CONFIG_DIR || path.join(os.homedir(), ".claude");
export const projectsDir = () => path.join(claudeDir(), "projects");

/** Switchboard's own data. Never inside Claude Code's folder. */
export const dataDir = () => process.env.SWITCHBOARD_HOME || path.join(os.homedir(), ".switchboard");

export function ensureDataDir() {
  const d = dataDir();
  fs.mkdirSync(path.join(d, "logs"), { recursive: true });
  return d;
}
