import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { EXIT_CODES, classifyKonamiResponse } from "./classify.mjs";
import { ensureDir, nowJst, writeJsonAtomic } from "./html.mjs";
import { acquireLock } from "./lock.mjs";
import { absUrl, loadSites } from "./sites.mjs";
import { commitSnapshot, updateGlobalStatus } from "./storage.mjs";
import * as ddr from "../games/ddr.mjs";
import * as gitadora from "../games/gitadora.mjs";
import * as iidx from "../games/iidx.mjs";
import * as jubeat from "../games/jubeat.mjs";
import * as popn from "../games/popn.mjs";
import * as sdvx from "../games/sdvx.mjs";

export const GAME_ORDER = ["sdvx", "iidx", "popn", "jubeat", "ddr", "gitadora"];
export const MODULES = { sdvx, iidx, popn, jubeat, ddr, gitadora };

function maybeNotify(enabled, title, message) {
  if (!enabled || process.platform !== "darwin") return;
  try {
    const script = `display notification ${JSON.stringify(message)} with title ${JSON.stringify(title)}`;
    spawnSync("osascript", ["-e", script], { stdio: "ignore" });
  } catch {
    /* best effort notification */
  }
}

export function resolveSelectedGames(sites, onlyList = null, skipList = null) {
  const only = onlyList && onlyList.length ? new Set(onlyList) : null;
  const skip = skipList && skipList.length ? new Set(skipList) : new Set();
  return GAME_ORDER.filter((g) => {
    if (only && !only.has(g)) return false;
    if (skip.has(g)) return false;
    const cfg = sites.games?.[g];
    return Boolean(cfg && cfg.enabled !== false && (!cfg.opt_in || only));
  });
}

export function getProbeTarget(sites, gameNames) {
  for (const name of gameNames) {
    const cfg = sites.games?.[name];
    if (!cfg || cfg.enabled === false) continue;
    const rel = cfg.paths?.profile || cfg.paths?.status || cfg.paths?.index || "index.html";
    return {
      url: absUrl(sites, cfg, rel),
      referrer: `${sites.host.replace(/\/$/, "")}${cfg.hub}`,
    };
  }
  return {
    url: `${sites.host.replace(/\/$/, "")}/gate/eapass/menu.html`,
    referrer: `${sites.host.replace(/\/$/, "")}/`,
  };
}

export async function runPostHook(root, hookArg, payload) {
  const hook = hookArg || process.env.BEMANI_POST_HOOK;
  if (!hook) return null;
  const resolved = path.resolve(root, hook);
  if (!fs.existsSync(resolved)) {
    throw new Error(`Post-scrape hook not found: ${resolved}`);
  }
  if (resolved.endsWith(".mjs") || resolved.endsWith(".js")) {
    const mod = await import(pathToFileURL(resolved).href);
    const fn = mod.default || mod.onScrapeComplete;
    if (typeof fn !== "function") {
      throw new Error(`Hook ${resolved} must export default or onScrapeComplete(payload)`);
    }
    return await fn(payload);
  }
  const payloadPath = path.join(payload.outRoot, "hook-payload.json");
  writeJsonAtomic(payloadPath, payload);
  const res = spawnSync(resolved, [payloadPath], {
    stdio: "inherit",
    env: { ...process.env, BEMANI_OUT_DIR: payload.outRoot },
  });
  if (res.status !== 0) {
    throw new Error(`Hook exited with status ${res.status}`);
  }
  return { ok: true, status: 0 };
}

/**
 * Execute preflight + sequential multi-game fetch/parse/commit using any `fetchPage(url, referrer, opts)`.
 */
export async function runScrapePipeline({
  root,
  outRoot,
  fetchPage,
  options = {},
  onProgress = () => {},
  log = console.error,
}) {
  const sites = loadSites(root);
  ensureDir(outRoot);

  const selectedGames = resolveSelectedGames(sites, options.only, options.skip);
  if (selectedGames.length === 0) {
    throw Object.assign(new Error("No enabled games selected."), { exitCode: 2 });
  }

  const release = acquireLock(path.join(outRoot, ".scrape.lock"), "scrape");
  const notify = Boolean(options.notifyOnExpire);
  const results = [];
  let finalExitCode = 0;
  let preflight = null;

  try {
    onProgress({ stage: "preflight", game: null, message: "Checking Konami session..." });
    const target = getProbeTarget(sites, selectedGames);
    const probeRes = await fetchPage(target.url, target.referrer);
    preflight = classifyKonamiResponse(probeRes, {
      requestedUrl: target.url,
      requireBasicCourse: false,
      requirePlaydata: false,
      basicCourseDeny: sites.basic_course_deny,
    });
    updateGlobalStatus(outRoot, { globalCheck: preflight });

    if (!preflight.ok) {
      log(JSON.stringify({ step: "preflight", ...preflight }));
      if (
        preflight.status === "login_expired" ||
        preflight.status === "no_eapass" ||
        preflight.status === "captcha_or_blocked"
      ) {
        maybeNotify(notify, "BEMANI Scraper", preflight.hint || preflight.reason);
      }
      const summary = {
        finished_at: nowJst(),
        root,
        outRoot,
        exitCode: preflight.exitCode,
        has_premium: Boolean(preflight.hasPremium),
        auth: preflight,
        results: [],
      };
      writeJsonAtomic(path.join(outRoot, "daily-last.json"), summary);
      return summary;
    }

    const hasPremium = !options.noPremium && Boolean(preflight?.hasPremium);

    for (const game of selectedGames) {
      const mod = MODULES[game];
      onProgress({ stage: "game_start", game, message: `Scraping ${game}...` });
      log(JSON.stringify({ step: "game_start", game, has_premium: hasPremium, at: nowJst() }));

      const fetchResult = await mod.fetchGame({
        root,
        sites,
        outRoot,
        fetchPage,
        hasPremium,
        skipMeta: Boolean(options.skipMeta),
        forceMeta: Boolean(options.forceMeta),
        currentOnly: Boolean(options.currentOnly),
        maxPages: options.maxPages ?? null,
        log: (line) => {
          onProgress({ stage: "game_progress", game, detail: line });
          log(line);
        },
      });

      const prevLatestScoresPath = path.join(outRoot, game, "latest.scores.json");
      let runPayload;
      if (fetchResult.status === "ok") {
        onProgress({ stage: "game_parse", game, message: `Parsing ${game}...` });
        const parsed = mod.parseSnapshot(fetchResult.snapDir, { root, outRoot, fetchResult });
        runPayload = commitSnapshot({
          game,
          snapDir: fetchResult.snapDir,
          outRoot,
          parsed,
          prevLatestScoresPath,
        });
      } else {
        runPayload = commitSnapshot({
          game,
          snapDir: fetchResult.snapDir,
          outRoot,
          prevLatestScoresPath,
          parsed: {
            status: fetchResult.status,
            started_at: fetchResult.started_at,
            finished_at: nowJst(),
            pages_fetched: fetchResult.pages_fetched ?? 0,
            charts_parsed: 0,
            charts_with_score: 0,
            parser_version: mod.PARSER_VERSION,
            warnings: fetchResult.warnings || [],
            error: fetchResult.error || fetchResult.status,
          },
        });
      }

      const exitCode =
        runPayload.status === "ok"
          ? 0
          : (EXIT_CODES[runPayload.status] ?? fetchResult.exitCode ?? 1);
      results.push({
        game,
        status: runPayload.status,
        snapshot: runPayload.snapshot,
        charts_parsed: runPayload.charts_parsed,
        charts_with_score: runPayload.charts_with_score,
        error: runPayload.error,
        hint: fetchResult.hint || null,
        exitCode,
      });

      if (exitCode !== 0 && finalExitCode === 0) finalExitCode = exitCode;

      if (fetchResult.abortRun) {
        log(
          JSON.stringify({
            step: "abort_run",
            game,
            status: runPayload.status,
            error: runPayload.error,
            hint: fetchResult.hint,
          }),
        );
        if (
          runPayload.status === "login_expired" ||
          runPayload.status === "no_eapass" ||
          runPayload.status === "captcha_or_blocked"
        ) {
          maybeNotify(notify, "BEMANI Scraper", fetchResult.hint || runPayload.error);
        }
        break;
      }
    }

    const summary = {
      finished_at: nowJst(),
      root,
      outRoot,
      exitCode: finalExitCode,
      has_premium: hasPremium,
      auth: preflight,
      results,
    };
    writeJsonAtomic(path.join(outRoot, "daily-last.json"), summary);

    try {
      const hookResult = await runPostHook(root, options.hook, summary);
      if (hookResult !== null) summary.hook = hookResult;
    } catch (err) {
      summary.hook_error = String(err?.message || err);
      if (summary.exitCode === 0) summary.exitCode = 1;
    }

    return summary;
  } finally {
    release();
  }
}
