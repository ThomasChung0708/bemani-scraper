#!/usr/bin/env node
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { EXIT_CODES } from "./core/classify.mjs";
import { readJson } from "./core/html.mjs";
import { LockError } from "./core/lock.mjs";
import { MODULES } from "./core/pipeline.mjs";
import { commitSnapshot } from "./core/storage.mjs";
import { startBridgeServer } from "./server/bridge.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, "..");

function parseArgs(argv) {
  const cmd = argv[0] && !argv[0].startsWith("-") ? argv[0] : "help";
  const rest = cmd === "help" && argv[0]?.startsWith("-") ? argv : argv.slice(1);
  const flags = new Set();
  const values = {};

  for (let i = 0; i < rest.length; i++) {
    const a = rest[i];
    if (!a.startsWith("--")) continue;
    const eq = a.indexOf("=");
    if (eq >= 0) {
      values[a.slice(2, eq)] = a.slice(eq + 1);
      continue;
    }
    const key = a.slice(2);
    const next = rest[i + 1];
    if (next && !next.startsWith("--")) {
      values[key] = next;
      i++;
    } else {
      flags.add(key);
    }
  }
  return { cmd, flags, values };
}

function buildRunOptions(flags, values) {
  const split = (v) =>
    v
      ? v
          .split(",")
          .map((s) => s.trim())
          .filter(Boolean)
      : null;
  return {
    only: split(values.only),
    skip: split(values.skip),
    noPremium: flags.has("no-premium"),
    skipMeta: flags.has("skip-meta"),
    forceMeta: flags.has("force-meta"),
    currentOnly: flags.has("current-only"),
    maxPages: values["max-pages"] ? Number(values["max-pages"]) : null,
    hook: values.hook || null,
    notifyOnExpire: flags.has("notify-on-expire"),
  };
}

async function cmdServe(flags, values) {
  const outRoot = path.resolve(ROOT, values["out-dir"] || "out");
  const port = values.port != null ? Number(values.port) : 7573;
  const defaultRunOptions = buildRunOptions(flags, values);

  const bridge = await startBridgeServer({
    root: ROOT,
    outRoot,
    port,
    defaultRunOptions,
  });

  console.error(
    JSON.stringify({
      step: "serve_ready",
      port: bridge.port,
      url: `http://127.0.0.1:${bridge.port}/`,
      collector_url: bridge.collectorUrl,
    }),
  );

  const shutdown = async () => {
    await bridge.close();
    process.exit(0);
  };
  process.once("SIGINT", shutdown);
  process.once("SIGTERM", shutdown);
}

async function cmdCollect(flags, values) {
  const outRoot = path.resolve(ROOT, values["out-dir"] || "out");
  const port = values.port != null ? Number(values.port) : 7573;
  const connectTimeoutMs = values["connect-timeout-ms"]
    ? Number(values["connect-timeout-ms"])
    : 90000;
  const runOptions = buildRunOptions(flags, values);

  let bridge;
  try {
    bridge = await startBridgeServer({
      root: ROOT,
      outRoot,
      port,
      prequeuedRunOptions: runOptions,
      connectTimeoutMs,
    });
  } catch (err) {
    if (err instanceof LockError) {
      console.error(
        JSON.stringify({ status: "profile_locked", error: err.message, holder: err.holder }),
      );
      process.exitCode = err.exitCode;
      return;
    }
    throw err;
  }

  console.error(
    JSON.stringify({
      step: "bridge_ready",
      port: bridge.port,
      url: `http://127.0.0.1:${bridge.port}/`,
      collector_url: bridge.collectorUrl,
    }),
  );

  try {
    const summary = await bridge.prequeuedRun.finishedPromise;
    // Give collector ~300ms to receive the final "done" response before closing socket
    await new Promise((r) => setTimeout(r, 300));
    console.log(JSON.stringify(summary, null, 2));
    process.exitCode = summary?.exitCode ?? EXIT_CODES.failed;
  } finally {
    await bridge.close();
  }
}

async function cmdStatus(values) {
  const outRoot = path.resolve(ROOT, values["out-dir"] || "out");
  const statusPath = path.join(outRoot, "status.json");
  const localStatus = fs.existsSync(statusPath) ? readJson(statusPath) : null;
  const port = values.port != null ? Number(values.port) : 7573;

  let serverState = null;
  try {
    const res = await fetch(`http://127.0.0.1:${port}/api/status`);
    if (res.ok) serverState = await res.json();
  } catch {
    serverState = { running: false, port };
  }

  console.log(
    JSON.stringify(
      {
        server: serverState,
        status_file: localStatus,
      },
      null,
      2,
    ),
  );
}

async function cmdReparse(values) {
  const game = values.reparse || values.game;
  const snapDir = values.snap;
  if (!game || !MODULES[game] || !snapDir) {
    console.error("Usage: node src/cli.mjs reparse --game <sdvx|iidx|popn|jubeat|ddr|gitadora> --snap <dir>");
    process.exitCode = 2;
    return;
  }
  const outRoot = path.resolve(ROOT, values["out-dir"] || "out");
  const resolvedSnap = path.resolve(ROOT, snapDir);
  const prevLatestScoresPath = path.join(outRoot, game, "latest.scores.json");
  const parsed = MODULES[game].parseSnapshot(resolvedSnap, { root: ROOT });
  const runPayload = commitSnapshot({
    game,
    snapDir: resolvedSnap,
    outRoot,
    parsed,
    prevLatestScoresPath,
  });
  console.log(JSON.stringify(runPayload, null, 2));
  process.exitCode = runPayload.status === "ok" ? 0 : 1;
}

function printHelp() {
  console.log(`bemani-scraper CLI (zero-dependency browser collector bridge)

Usage:
  node src/cli.mjs serve [--port 7573] [default options]
  node src/cli.mjs collect [--port 7573|0] [--connect-timeout-ms 90000] [options]
  node src/cli.mjs status [--port 7573]
  node src/cli.mjs reparse --game <game> --snap <snapshotDir>

Options:
  --only sdvx,iidx,...   Run only specified games (sdvx,iidx,popn,jubeat,ddr,gitadora)
                         GITADORA Skill targets require explicit selection.
  --skip popn,...        Skip specified games
  --no-premium           Force Basic HTML scraping even if eaPREMIUM is active
  --skip-meta            Skip metadata backfill and GITADORA detail pages
  --force-meta           Re-fetch all metadata caches (SDVX, pop'n, jubeat, DDR)
  --current-only         Fetch current version only (IIDX / pop'n)
  --max-pages <n>        Limit paginated pages per style/game or GITADORA detail pages
  --hook <path>          Post-scrape .mjs module or executable script
  --notify-on-expire     Send macOS notification on login_expired / blocked
`);
}

async function main() {
  const { cmd, flags, values } = parseArgs(process.argv.slice(2));
  if (cmd === "serve") return await cmdServe(flags, values);
  if (cmd === "collect" || cmd === "scrape") return await cmdCollect(flags, values);
  if (cmd === "status") return await cmdStatus(values);
  if (cmd === "reparse") return await cmdReparse(values);
  printHelp();
}

main().catch((err) => {
  console.error(JSON.stringify({ ok: false, error: String(err?.stack || err) }));
  process.exit(err?.exitCode || 1);
});
