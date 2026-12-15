import fs from "node:fs";
import path from "node:path";
import { classifyKonamiResponse } from "../core/classify.mjs";
import {
  decodeHtml, ensureDir, nowJst, randDelay, sleep, snapshotName, stripScriptsAndStyles, stripTags,
} from "../core/html.mjs";
import { absUrl, hubUrl } from "../core/sites.mjs";

export const GAME = "gitadora";
export const PARSER_VERSION = "1.0.1";

const GROUPS = [
  { gtype: "gf", stype: 1, category: "HOT" },
  { gtype: "gf", stype: 0, category: "OTHER" },
  { gtype: "dm", stype: 1, category: "HOT" },
  { gtype: "dm", stype: 0, category: "OTHER" },
];

function number(text) {
  const value = text?.replaceAll(",", "").match(/\d+(?:\.\d+)?/)?.[0];
  return value == null ? null : Number(value);
}

function cell(row, key) {
  for (const m of row.matchAll(/<td\b([^>]*)>([\s\S]*?)<\/td>/gi)) {
    if (m[1].match(/\bclass=["']([^"']*)/i)?.[1].split(/\s+/).includes(key)) {
      return stripTags(m[2]);
    }
  }
  return "";
}

export function parseProfile(raw) {
  const html = stripScriptsAndStyles(raw);
  const name = html.match(/class=["'][^"']*\bprofile_name_frame\b[^"']*["'][^>]*>([\s\S]*?)<\/div>/i);
  const profile = html.match(/<table\b[^>]*id=["']profile_tb["'][^>]*>([\s\S]*?)<\/table>/i)?.[1] || "";
  const row = profile.match(/<tr\b[^>]*>\s*<td\b[\s\S]*?<\/tr>/i)?.[0] || "";
  const cells = [...row.matchAll(/<td\b[^>]*>([\s\S]*?)<\/td>/gi)];
  return {
    player_name: stripTags(name?.[1]) || null,
    gf_skill: number(stripTags(cells[1]?.[1])),
    dm_skill: number(stripTags(cells[2]?.[1])),
  };
}

// Keep hyperlinks internal to the fetcher. Chart identity comes from the table, not URL tokens.
export function parseTargets(raw, group) {
  const html = stripScriptsAndStyles(raw);
  const table = html.match(/<table\b[^>]*class=["'][^"']*\bskill_table_tb\b[^"']*["'][^>]*>([\s\S]*?)<\/table>/i);
  if (!table) {
    // The other instrument may have records even when this one has never been played.
    const check = classifyKonamiResponse({ status: 200, html: raw });
    if (check.status === "no_playdata") return [];
    if (!check.ok) return null;
    // An empty HOT or OTHER list uses a message panel in place of the table.
    const emptyGroup = /<div\b[^>]*class=["'][^"']*\bcommon_tb_frame_black\b[^"']*["'][^>]*>\s*スキル対象曲がありません。?\s*<\/div>/i;
    return emptyGroup.test(html) ? [] : null;
  }
  const targets = [];
  for (const [row] of table[1].matchAll(/<tr\b[^>]*>[\s\S]*?<\/tr>/gi)) {
    const link = row.match(/<a\b([^>]*class=["'][^"']*\btext_link\b[^"']*["'][^>]*)>([\s\S]*?)<\/a>/i);
    if (!link && !/\bpart_(GUITAR|BASS|DRUM)\b/i.test(row)) continue;
    const title = stripTags(link?.[2]);
    const part = row.match(/\bpart_(GUITAR|BASS|DRUM)\b/i)?.[1].toUpperCase();
    const difficulty = row.match(/\bdiff_(BASIC|ADVANCED|EXTREME|MASTER)\b/i)?.[1].toUpperCase();
    const level = number(cell(row, "diff_cell"));
    const achievement = number(cell(row, "achive_cell"));
    const skill = number(cell(row, "skill_cell"));
    if (!title || !part || !difficulty || !level || achievement == null || achievement > 100 ||
        skill == null || (part === "DRUM") !== (group.gtype === "dm")) return null;
    const href = decodeHtml(link[1].match(/\bhref=["']([^"']+)["']/i)?.[1]);
    targets.push({
      href,
      chart: {
        title, part, difficulty, level, achievement, skill,
        style: group.gtype.toUpperCase(), category: group.category, position: targets.length + 1,
      },
    });
    if (targets.length === 25) break;
  }
  return targets;
}

// Detail pages can contain both guitar and bass at the same difficulty.
export function parseDetail(raw, chart) {
  const html = stripScriptsAndStyles(raw);
  const sections = html.split(/<div\b[^>]*class=["'][^"']*\bmd_part_(GUITAR|BASS|DRUM)?\b[^"']*["'][^>]*>/i);
  for (let i = 1; i < sections.length; i += 2) {
    if ((sections[i] || "DRUM").toUpperCase() !== chart.part) continue;
    for (const [table] of sections[i + 1].matchAll(/<table\b[^>]*>[\s\S]*?<\/table>/gi)) {
      const diff = table.match(/\bdiff_(BASIC|ADVANCED|EXTREME|MASTER)\b/i)?.[1];
      if (diff?.toUpperCase() !== chart.difficulty) continue;
      const rows = [...table.matchAll(/<tr\b[^>]*>[\s\S]*?<\/tr>/gi)]
        .map(([row]) => [...row.matchAll(/<td\b[^>]*class=["'][^"']*\br\b[^"']*["'][^>]*>[\s\S]*?<\/td>/gi)])
        .filter((cells) => cells.length);
      if (rows.length < 6 || rows[2].length < 2) return null;
      const value = (index) => number(stripTags(rows[index][0][0]));
      const badge = (index) => {
        const td = rows[2][index][0];
        return stripTags(td) || td.match(/class=["']([^"']*)/i)?.[1].trim().split(/\s+/)[2] || null;
      };
      if (value(3) !== chart.achievement || value(4) == null) return null;
      return {
        play_count: value(0), clear_count: value(1), lamp: badge(0), rank: badge(1),
        score: value(4), max_combo: value(5),
      };
    }
  }
  return null;
}

// A temporary error may be served as HTTP 200. Never treat it as a score.
function temporaryDetailError(html) {
  const text = stripTags(html);
  return text.includes("エラーが発生しました。") && text.includes("時間をおいてもう一度お試しください");
}

function detailUrl(href, listUrl, expected) {
  if (!href) return null;
  try {
    const url = new URL(href, listUrl);
    if (url.origin !== expected.origin || url.pathname !== expected.pathname ||
        url.username || url.password) return null;
    return url.href;
  } catch {
    return null;
  }
}

export async function fetchGame({ sites, outRoot, fetchPage, skipMeta, maxPages, log = console.error }) {
  const game = sites.games[GAME];
  const started_at = nowJst();
  const snapDir = path.join(outRoot, GAME, "snapshots", snapshotName(started_at));
  const rawDir = path.join(snapDir, "raw");
  ensureDir(rawDir);
  const result = { snapDir, started_at, pages_fetched: 0, warnings: [] };
  const profileUrl = absUrl(sites, game, game.paths.profile);
  const expected = new URL(absUrl(sites, game, game.paths.music_detail.split("?")[0]));
  let failure;

  async function get(url, referrer, name, allowEmptyGroup = false) {
    await sleep(randDelay());
    const res = await fetchPage(url, referrer);
    const check = classifyKonamiResponse(res, {
      requestedUrl: url, basicCourseDeny: sites.basic_course_deny,
    });
    if (!check.ok && !(allowEmptyGroup && check.status === "no_playdata")) {
      failure = {
        ...result, status: check.status, error: check.reason, hint: check.hint,
        abortRun: check.abortRun, exitCode: check.exitCode,
      };
      return null;
    }
    fs.writeFileSync(path.join(rawDir, name + ".html"), res.html);
    result.pages_fetched++;
    return res.html;
  }

  try {
    const profile = await get(profileUrl, hubUrl(sites, game), "profile");
    if (profile == null) return failure;
    let count = 0;
    let stopDetails = Boolean(skipMeta);
    for (const group of GROUPS) {
      const key = group.gtype + "_" + group.stype;
      const url = absUrl(sites, game, game.paths.skill, group);
      const html = await get(url, profileUrl, key, true);
      if (html == null) return failure;
      const targets = parseTargets(html, group);
      if (!targets) return { ...result, status: "suspect", error: "Unrecognized Skill table: " + key };
      if (stopDetails) continue;
      // Detail links identify a position within this list. Follow them before switching lists.
      const seen = new Set();
      for (const { href, chart } of targets) {
        if (maxPages > 0 && count >= maxPages) break;
        const detail = detailUrl(href, url, expected);
        if (!detail || seen.has(detail)) continue;
        seen.add(detail);
        count++;
        log(JSON.stringify({ game: GAME, step: "detail", group: key, current: chart.position, total: targets.length }));
        const page = await get(detail, url, key + "_" + chart.position);
        if (page == null) return failure;
        if (temporaryDetailError(page)) {
          stopDetails = true;
          break;
        }
      }
    }
    return { ...result, status: "ok" };
  } catch (err) {
    return { ...result, status: "failed", error: err.message, abortRun: true };
  }
}

export function parseSnapshot(snapDir, { fetchResult } = {}) {
  const raw = path.join(snapDir, "raw");
  const files = fs.readdirSync(raw).filter((f) => f.endsWith(".html"));
  const read = (key) => files.includes(key + ".html")
    ? fs.readFileSync(path.join(raw, key + ".html"), "utf8") : null;
  const captured_at = fetchResult?.started_at || nowJst(fs.statSync(raw).mtime);
  const result = {
    started_at: captured_at, finished_at: nowJst(), parser_version: PARSER_VERSION,
    pages_fetched: files.length, warnings: [],
  };
  const profile = parseProfile(read("profile"));
  if (!profile.player_name && profile.gf_skill == null && profile.dm_skill == null) {
    return { ...result, status: "suspect", error: "Unrecognized GITADORA profile" };
  }
  const charts = [];
  let unavailable = 0;
  for (const group of GROUPS) {
    const key = group.gtype + "_" + group.stype;
    const targets = parseTargets(read(key), group);
    if (!targets) return { ...result, status: "suspect", error: "Invalid Skill table: " + key };
    for (const { chart } of targets) {
      const name = key + "_" + chart.position;
      const html = read(name);
      if (html && temporaryDetailError(html)) {
        unavailable++;
        charts.push(chart);
        continue;
      }
      const detail = html && parseDetail(html, chart);
      if (html && !detail) {
        return { ...result, status: "suspect", error: "Unrecognized or mismatched detail: " + name };
      }
      charts.push({ ...chart, ...detail });
    }
  }
  for (const style of ["gf", "dm"]) {
    if (profile[style + "_skill"] > 0 && !charts.some((c) => c.style === style.toUpperCase())) {
      return { ...result, status: "suspect", error: "Missing Skill targets: " + style };
    }
  }
  if (!charts.length) return { ...result, status: "no_playdata", error: "No Skill targets" };
  const scored = charts.filter((c) => c.score > 0).length;
  if (unavailable) result.warnings.push("Temporary error on " + unavailable + " detail page(s). Kept Skill table data only for those targets.");
  if (scored < charts.length) result.warnings.push("Some targets have no detail score (" + scored + "/" + charts.length + ")");
  return {
    ...result, status: "ok", charts_parsed: charts.length, charts_with_score: scored,
    scores: {
      game: GAME, captured_at, parser_version: PARSER_VERSION,
      source_mode: "skill_targets", profile, charts,
    },
  };
}
