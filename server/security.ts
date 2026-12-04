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

// The page will be able to send input to Claude, so script injection must not run.
// Also stops Markdown images in transcripts from loading remote URLs.
const CSP = "default-src 'self'; img-src 'self' data:; style-src 'self' 'unsafe-inline'; font-src 'self'; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'";

export function guard(app: FastifyInstance, token: string, port: () => number, hookToken?: string) {
  app.addHook("onSend", async (_req, reply) => {
    reply.header("Content-Security-Policy", CSP);
    reply.header("X-Content-Type-Options", "nosniff");
    reply.header("Referrer-Policy", "no-referrer");
  });
  app.addHook("onRequest", async (req: FastifyRequest, reply: FastifyReply) => {
    const p = port();
    const hosts = [`127.0.0.1:${p}`, `localhost:${p}`];
    if (!hosts.includes(String(req.headers.host ?? ""))) return reply.code(403).send("Bad host");
    const origin = req.headers.origin;
    if (origin && !hosts.some((h) => origin === `http://${h}`)) return reply.code(403).send("Bad origin");

    // Hooks from our own claude processes carry a separate token, and nothing else is accepted on /hooks.
    if (req.url === "/hooks" || req.url.startsWith("/hooks?")) {
      const bearer = String(req.headers.authorization ?? "").replace(/^Bearer\s+/i, "");
      if (hookToken && bearer && same(bearer, hookToken)) return;
      return reply.code(401).send({});
    }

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
