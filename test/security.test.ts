import { afterAll, beforeAll, describe, expect, it } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import http from "node:http";
import net from "node:net";

let base = "";
let token = "";
let stop: () => Promise<void>;

beforeAll(async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "sb-sec-"));
  process.env.SWITCHBOARD_HOME = path.join(dir, "home");
  process.env.CLAUDE_CONFIG_DIR = path.join(dir, "claude");
  fs.mkdirSync(path.join(dir, "claude", "projects"), { recursive: true });
  const { start } = await import("../server/index.js");
  const s = await start({ port: 0 });
  stop = s.stop;
  base = `http://127.0.0.1:${s.port}`;
  token = new URL(s.url).searchParams.get("t")!;
});
afterAll(() => stop?.());

// fetch() won't let us set Host, so use http.request.
function req(p: string, headers: Record<string, string> = {}) {
  return new Promise<{ status: number; location?: string; cookie?: string[] }>((resolve, reject) => {
    const u = new URL(base + p);
    const r = http.request({ host: u.hostname, port: u.port, path: u.pathname + u.search, headers: { host: u.host, ...headers } }, (res) => {
      res.resume();
      resolve({ status: res.statusCode!, location: res.headers.location, cookie: res.headers["set-cookie"] });
    });
    r.on("error", reject);
    r.end();
  });
}
const auth = () => ({ cookie: `sb_token=${token}` });

// http.request waits on upgrade requests, so speak raw HTTP and read the status line.
function wsStatus(headers: Record<string, string>) {
  return new Promise<number>((resolve, reject) => {
    const u = new URL(base);
    const sock = net.connect(Number(u.port), "127.0.0.1", () => {
      const lines = [
        "GET /ws HTTP/1.1",
        `Host: ${u.host}`,
        "Connection: Upgrade",
        "Upgrade: websocket",
        "Sec-WebSocket-Version: 13",
        "Sec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==",
        ...Object.entries(headers).map(([k, v]) => `${k}: ${v}`),
      ];
      sock.write(lines.join("\r\n") + "\r\n\r\n");
    });
    sock.once("data", (d) => {
      resolve(Number(d.toString().split(" ")[1]));
      sock.destroy();
    });
    sock.on("error", reject);
  });
}

describe("security", () => {
  it("rejects requests without the token", async () => {
    expect((await req("/api/projects")).status).toBe(401);
    expect((await req("/api/projects", { cookie: "sb_token=" + "0".repeat(64) })).status).toBe(401);
  });

  it("accepts the cookie", async () => {
    expect((await req("/api/projects", auth())).status).toBe(200);
  });

  it("swaps the token link for an HttpOnly cookie", async () => {
    const r = await req(`/?t=${token}`);
    expect(r.status).toBe(302);
    expect(r.location).toBe("/");
    expect(r.cookie?.[0]).toMatch(/HttpOnly/i);
    expect(r.cookie?.[0]).toMatch(/SameSite=Strict/i);
  });

  it("rejects a foreign Host (DNS rebinding)", async () => {
    expect((await req("/api/projects", { ...auth(), host: "evil.test:" + new URL(base).port })).status).toBe(403);
  });

  it("accepts /hooks only with the hook token, never the browser cookie", async () => {
    const post = (headers: Record<string, string>) =>
      new Promise<number>((resolve, reject) => {
        const u = new URL(base);
        const r = http.request({ host: u.hostname, port: u.port, path: "/hooks", method: "POST", headers: { host: u.host, "content-type": "application/json", ...headers } }, (res) => {
          res.resume();
          resolve(res.statusCode!);
        });
        r.on("error", reject);
        r.end(JSON.stringify({ hook_event_name: "Stop", session_id: "x" }));
      });
    expect(await post({})).toBe(401);
    expect(await post(auth())).toBe(401);
    expect(await post({ authorization: `Bearer ${token}` })).toBe(401);
    const settings = JSON.parse(fs.readFileSync(path.join(process.env.SWITCHBOARD_HOME!, "hooks-settings.json"), "utf8"));
    const hook = settings.hooks.Stop[0].hooks[0];
    expect(hook.type).toBe("http");
    expect(hook.headers.Authorization).toBe("Bearer $SB_HOOK_TOKEN"); // the token itself is never written to disk
    expect(hook.url).toBe(`${base}/hooks`);
  });

  it("rejects a foreign Origin (CSRF), including WebSocket upgrades", async () => {
    expect((await req("/api/projects", { ...auth(), origin: "http://evil.test" })).status).toBe(403);
    expect(await wsStatus({ ...auth(), Origin: "http://evil.test" })).toBe(403);
    expect(await wsStatus({ Origin: base })).toBe(401);
    expect(await wsStatus({ ...auth(), Origin: base })).toBe(101);
  });
});
