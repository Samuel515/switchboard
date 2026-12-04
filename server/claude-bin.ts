// Which claude to run: a standalone install first, then the newest copy bundled with the VS Code extension.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";

export type ClaudeBin = { path: string; source: "path" | "local" | "vscode"; version?: string };

let cached: ClaudeBin | null | undefined;

export function findClaude(refresh = false): ClaudeBin | null {
  if (cached !== undefined && !refresh) return cached;
  cached = locate();
  if (cached) {
    try {
      cached.version = execFileSync(cached.path, ["--version"], { encoding: "utf8", timeout: 15000, windowsHide: true }).trim().split(" ")[0];
    } catch {}
  }
  return cached;
}

function locate(): ClaudeBin | null {
  const win = process.platform === "win32";
  const exe = win ? "claude.exe" : "claude";

  // On PATH. On Windows, only a real .exe (an npm .cmd shim can't run under node-pty directly).
  try {
    const out = execFileSync(win ? "where.exe" : "which", [win ? "claude" : "claude"], { encoding: "utf8", windowsHide: true, timeout: 5000 });
    const hit = out
      .split(/\r?\n/)
      .map((s) => s.trim())
      .find((p) => p && (!win || p.toLowerCase().endsWith(".exe")) && fs.existsSync(p));
    if (hit) return { path: hit, source: "path" };
  } catch {}

  const local = path.join(os.homedir(), ".local", "bin", exe);
  if (fs.existsSync(local)) return { path: local, source: "local" };

  // VS Code extension: ~/.vscode/extensions/anthropic.claude-code-<version>-<platform>/resources/native-binary/claude(.exe)
  const ext = path.join(os.homedir(), ".vscode", "extensions");
  try {
    const dirs = fs
      .readdirSync(ext)
      .filter((d) => d.startsWith("anthropic.claude-code-"))
      .map((d) => ({ d, v: d.match(/claude-code-(\d+)\.(\d+)\.(\d+)/)?.slice(1).map(Number) ?? [0, 0, 0] }))
      .sort((a, b) => b.v[0]! - a.v[0]! || b.v[1]! - a.v[1]! || b.v[2]! - a.v[2]!);
    for (const { d } of dirs) {
      const p = path.join(ext, d, "resources", "native-binary", exe);
      if (fs.existsSync(p)) return { path: p, source: "vscode" };
    }
  } catch {}
  return null;
}
