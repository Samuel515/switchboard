#!/usr/bin/env node
import { start } from "../dist/server/index.js";

const args = process.argv.slice(2);
if (args.includes("--help") || args.includes("-h")) {
  console.log(`Usage: switchboard [--port <n>] [--no-open]

Starts Switchboard on 127.0.0.1 and opens it in your browser.`);
  process.exit(0);
}
const i = args.indexOf("--port");
const port = i >= 0 ? Number(args[i + 1]) : undefined;

try {
  const { url, stop } = await start({ port });
  console.log(`Switchboard is running: ${url}`);
  if (!args.includes("--no-open")) (await import("open")).default(url).catch(() => {});
  const quit = () => stop().finally(() => process.exit(0));
  process.on("SIGINT", quit);
  process.on("SIGTERM", quit);
} catch (e) {
  if (e && e.code === "EADDRINUSE") {
    console.error(`Port ${port ?? 4317} is in use. Is Switchboard already running? Use --port to pick another.`);
    process.exit(1);
  }
  throw e;
}
