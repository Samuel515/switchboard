// The server can read every transcript (and later start processes), so:
// 127.0.0.1 only, a per-install token, and Host/Origin checks against DNS rebinding and CSRF.
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";

export const COOKIE = "sb_token";

export function loadToken(dir: string): string {
  const file = path.join(dir, "token");
  try {
    const t = fs.readFileSync(file, "utf8").trim();
    if (/^[0-9a-f]{64}$/.test(t)) return t;
  } catch {}
  const t = crypto.randomBytes(32).toString("hex");
  fs.writeFileSync(file, t, { mode: 0o600 });
  return t;
}

const same = (a: string, b: string) => {
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  return x.length === y.length && crypto.timingSafeEqual(x, y);
};

export function guard(app: FastifyInstance, token: string, port: () => number) {
  app.addHook("onRequest", async (req: FastifyRequest, reply: FastifyReply) => {
    const p = port();
    const hosts = [`127.0.0.1:${p}`, `localhost:${p}`];
    if (!hosts.includes(String(req.headers.host ?? ""))) return reply.code(403).send("Bad host");
    const origin = req.headers.origin;
    if (origin && !hosts.some((h) => origin === `http://${h}`)) return reply.code(403).send("Bad origin");

    // First visit: the CLI opens /?t=<token>. Swap it for a cookie and drop it from the URL.
    const q = (req.query as Record<string, unknown> | undefined)?.t;
    if (req.method === "GET" && typeof q === "string" && same(q, token)) {
      reply.setCookie(COOKIE, token, { httpOnly: true, sameSite: "strict", path: "/" });
      return reply.redirect(req.url.split("?")[0] || "/");
    }
    const c = req.cookies?.[COOKIE];
    if (typeof c === "string" && same(c, token)) return;
    reply
      .code(401)
      .type("text/html")
      .send(
        `<!doctype html><meta charset="utf-8"><title>Switchboard</title><body style="background:#0B0C0E;color:#E4E6EA;font:14px system-ui;padding:40px">Open Switchboard from the link the <code>switchboard</code> command printed.</body>`,
      );
  });
}
