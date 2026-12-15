import fs from "node:fs";
import path from "node:path";
import { ensureDir, nowJst, readJson, writeJsonAtomic } from "./html.mjs";

export function summarizeProfile(profile) {
  if (!profile || typeof profile !== "object") return null;
  const out = {};
  for (const key of [
    "player_name",
    "player_id",
    "dj_name",
    "iidx_id",
    "dan_rank",
    "dan_rank_dp",
    "popn_class",
    "volforce",
    "play_count",
    "skill_level",
    "jubility",
    "flare_skill",
    "flare_skill_dp",
    "gf_skill",
    "dm_skill",
  ]) {
    if (profile[key] != null && profile[key] !== "") out[key] = profile[key];
  }
  return Object.keys(out).length ? out : profile;
}

export function checkDropGuard(parsedOrCount, prevPath) {
  if (parsedOrCount == null || !prevPath || !fs.existsSync(prevPath)) return null;
  try {
    const prev = readJson(prevPath);
    const prevCharts = Array.isArray(prev.charts) ? prev.charts : [];
    const prevCount = prevCharts.length;
    if (typeof parsedOrCount === "number") {
      if (prevCount > 0 && parsedOrCount < prevCount * 0.8) {
        const dropPct = (((prevCount - parsedOrCount) / prevCount) * 100).toFixed(1);
        return `charts_parsed dropped ${dropPct}% (${parsedOrCount} vs prev ${prevCount})`;
      }
      return null;
    }

    const currParsed = parsedOrCount.charts_parsed ?? 0;
    const currWithScore = parsedOrCount.charts_with_score ?? 0;
    const prevWithScore = prevCharts.filter((c) => c.score && c.score > 0).length;
    if (prevWithScore > 0 && currWithScore < prevWithScore * 0.8) {
      const dropPct = (((prevWithScore - currWithScore) / prevWithScore) * 100).toFixed(1);
      return `charts_with_score dropped ${dropPct}% (${currWithScore} vs prev ${prevWithScore})`;
    }

    const prevMode = prev.source_mode || "basic_html";
    const currMode = parsedOrCount.scores?.source_mode || "basic_html";
    if (prevMode === currMode && prevCount > 0 && currParsed < prevCount * 0.8) {
      const dropPct = (((prevCount - currParsed) / prevCount) * 100).toFixed(1);
      return `charts_parsed dropped ${dropPct}% (${currParsed} vs prev ${prevCount})`;
    }
  } catch {
    return null;
  }
  return null;
}

/**
 * Commit parsed output for one snapshot and update out/<game>/latest.json,
 * out/<game>/latest.scores.json, and out/status.json.
 */
export function commitSnapshot({ game, snapDir, outRoot, parsed, prevLatestScoresPath }) {
  const gameOut = path.join(outRoot, game);
  ensureDir(gameOut);
  const snapName = path.basename(snapDir);

  let status = parsed.status || "ok";
  let error = parsed.error || null;
  const suspectError =
    status === "ok" ? checkDropGuard(parsed, prevLatestScoresPath) : null;
  if (suspectError) {
    status = "suspect";
    error = suspectError;
  }

  const runPayload = {
    game,
    snapshot: snapName,
    started_at: parsed.started_at,
    finished_at: parsed.finished_at || nowJst(),
    status,
    pages_fetched: parsed.pages_fetched ?? 0,
    charts_parsed: parsed.charts_parsed ?? 0,
    charts_with_score: parsed.charts_with_score ?? 0,
    parser_version: parsed.parser_version,
    warnings: parsed.warnings || [],
    error,
  };
  if (parsed.scores?.source_mode) runPayload.source_mode = parsed.scores.source_mode;
  if (parsed.meta) runPayload.meta = parsed.meta;

  if (status === "ok" && parsed.scores) {
    writeJsonAtomic(path.join(snapDir, "scores.json"), parsed.scores);
  }
  writeJsonAtomic(path.join(snapDir, "run.json"), runPayload);

  if (status === "ok" && parsed.scores) {
    const latestMeta = {
      game,
      snapshot: snapName,
      snapshot_dir: path.relative(outRoot, snapDir),
      captured_at: parsed.scores.captured_at,
      player_id: parsed.scores.player_id ?? null,
      charts_parsed: parsed.charts_parsed,
      charts_with_score: parsed.charts_with_score,
      profile_summary: summarizeProfile(parsed.scores.profile),
    };
    writeJsonAtomic(path.join(gameOut, "latest.json"), latestMeta);
    writeJsonAtomic(path.join(gameOut, "latest.scores.json"), parsed.scores);
  }

  updateGlobalStatus(outRoot, { game, runPayload });
  return runPayload;
}

export function updateGlobalStatus(outRoot, { game = null, runPayload = null, globalCheck = null } = {}) {
  const statusPath = path.join(outRoot, "status.json");
  let doc = { schema_version: 1, updated_at: nowJst(), auth: null, games: {} };
  if (fs.existsSync(statusPath)) {
    try {
      doc = { ...doc, ...readJson(statusPath) };
    } catch {
      /* reset corrupt file */
    }
  }
  doc.updated_at = nowJst();
  if (globalCheck) {
    doc.auth = {
      status: globalCheck.status,
      checked_at: nowJst(),
      reason: globalCheck.reason || null,
      hint: globalCheck.hint || null,
      has_premium: Boolean(globalCheck.hasPremium),
      userstatus: globalCheck.userstatus?.state || null,
    };
  }
  doc.games = doc.games || {};
  if (game && runPayload) {
    const prev = doc.games[game] || {};
    doc.games[game] = {
      last_run_at: runPayload.finished_at,
      last_status: runPayload.status,
      last_success_at:
        runPayload.status === "ok" ? runPayload.finished_at : (prev.last_success_at ?? null),
      last_snapshot:
        runPayload.status === "ok" ? runPayload.snapshot : (prev.last_snapshot ?? null),
      charts_with_score:
        runPayload.status === "ok"
          ? runPayload.charts_with_score
          : (prev.charts_with_score ?? null),
      message: runPayload.status === "ok" ? null : runPayload.error,
    };
  }
  writeJsonAtomic(statusPath, doc);
  return doc;
}
