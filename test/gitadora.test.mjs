import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { resolveSelectedGames, runScrapePipeline } from "../src/core/pipeline.mjs";
import { loadSites } from "../src/core/sites.mjs";
import { fetchGame, parseTargets, parseProfile, parseSnapshot, parseDetail } from "../src/games/gitadora.mjs";

const root = fileURLToPath(new URL("../", import.meta.url));
const profile = `<div class="profile_name_frame">A &amp; B</div>
  <table id="profile_tb"><thead><tr><th>Skill</th></tr></thead>
  <tbody><tr><td>Skill</td><td>128.56</td><td>0.00</td></tr></tbody></table>`;
const group = { gtype: "gf", category: "HOT" };
const row = `<tr><td><a class="text_link" href="music_detail.html?gtype=gf&amp;index=42">A &amp; B</a>
  <div class="part_box part_BASS"></div><div class="diff_box diff_EXTREME"></div></td>
  <td class="diff_cell">7.00</td><td class="achive_cell">91.83 %</td>
  <td class="skill_cell">128.56 <span>+0.10</span></td></tr>`;
const table = (rows) => '<table class="skill_table_tb"><tbody>' + rows + '</tbody></table>';
const detail = `<div class="md_part_BASS"></div><div class="md_list_contents"><table>
  <thead><tr><th class="diff_EXTREME">7.00</th></tr></thead><tbody>
  <tr><td class="r">12 回</td></tr><tr><td class="r">9 回</td></tr>
  <tr><td class="r icon clear"></td><td class="r icon S"></td></tr>
  <tr><td class="r">91.83%</td></tr><tr><td class="r">958,233</td></tr>
  <tr><td class="r">532</td></tr></tbody></table></div>`;

test("gitadora is opt-in and respects skip and legacy configuration", () => {
  const sites = loadSites(root);
  assert.deepEqual(resolveSelectedGames(sites), ["sdvx", "iidx", "popn", "jubeat", "ddr"]);
  assert.deepEqual(resolveSelectedGames(sites, ["gitadora"]), ["gitadora"]);
  assert.deepEqual(resolveSelectedGames(sites, ["gitadora"], ["gitadora"]), []);
  delete sites.games.gitadora;
  assert.deepEqual(resolveSelectedGames(sites, ["gitadora"]), []);
});

test("profile and Skill use distinct units, limit each table to 25 and keep instrument", () => {
  assert.deepEqual(parseProfile(profile), { player_name: "A & B", gf_skill: 128.56, dm_skill: 0 });
  const targets = parseTargets(table(row.repeat(26)), group);
  assert.equal(targets.length, 25);
  assert.equal(targets[24].chart.position, 25);
  assert.deepEqual(targets[0].chart, {
    title: "A & B", part: "BASS", difficulty: "EXTREME", level: 7, achievement: 91.83,
    skill: 128.56, style: "GF", category: "HOT", position: 1,
  });
  assert.equal(parseTargets(table(row), { gtype: "dm" }), null);
  assert.equal(parseTargets(table(row.replace("91.83", "---")), group), null);
  assert.equal(parseTargets("<html></html>", group), null);
});

test("an explicit empty Skill group is valid, but missing, hidden or login pages are not", () => {
  const empty = '<div class="common_tb_frame_black" style="padding:50px">\n  スキル対象曲がありません。\n</div>';
  assert.deepEqual(parseTargets(empty, group), []);
  assert.equal(parseTargets("<script>" + empty + "</script>", group), null);
  assert.equal(parseTargets('<input type="password">' + empty, group), null);
  assert.equal(parseTargets(null, group), null);
  assert.equal(parseTargets(empty.replace("スキル対象曲がありません。", "エラー"), group), null);
});

test("detail requires matching part, difficulty and achievement; DRUM can have an empty suffix", () => {
  const chart = parseTargets(table(row), group)[0].chart;
  const guitar = detail.replace("BASS", "GUITAR").replace("958,233", "1");
  assert.deepEqual(parseDetail(guitar + detail, chart), {
    score: 958233, play_count: 12, clear_count: 9, lamp: "clear", rank: "S", max_combo: 532,
  });
  assert.equal(parseDetail(guitar, chart), null);
  assert.equal(parseDetail(detail.replace("EXTREME", "MASTER"), chart), null);
  assert.equal(parseDetail(detail.replace("91.83", "97.40"), chart), null);
  const drum = parseTargets(table(row.replace("BASS", "DRUM")), { gtype: "dm", category: "OTHER" });
  assert.equal(parseDetail(detail.replace("BASS", ""), drum[0].chart).score, 958233);
});

function temp(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "gitadora-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

test("DM ordinary clears have no badge class; preserve explicit badges and normalize none", () => {
  const chart = { part: "DRUM", difficulty: "EXTREME", achievement: 91.83 };
  const ordinary = detail.replace("BASS", "").replace("icon clear", "score_data_clear ")
    .replace("icon S", "score_data_rank none");
  const parsed = parseDetail(ordinary, chart);
  assert.equal(parsed.lamp, "clear");
  assert.equal(parsed.rank, null);
  assert.equal(parseDetail(ordinary.replace("9 回", "0 回"), chart).lamp, null);
  for (const token of ["fc", "exc"]) {
    assert.equal(parseDetail(ordinary.replace("score_data_clear ", "score_data_clear " + token), chart).lamp, token);
  }
});

test("pipeline follows only local detail links, saves no URLs in charts and reparses offline", async (t) => {
  const outRoot = temp(t);
  const calls = [];
  const foreign = row.replace("music_detail.html", "https://example.org/music_detail.html")
    .replace("part_BASS", "part_GUITAR").replace("A &amp; B", "Another");
  const fetchPage = async (url) => {
    const { origin, pathname, searchParams } = new URL(url);
    calls.push(url);
    assert.equal(origin, "https://p.eagate.573.jp");
    let html = profile;
    if (pathname.endsWith("/skill.html")) {
      html = searchParams.get("gtype") === "dm"
        ? '<div class="common_tb_frame_black">スキル対象曲がありません。</div>'
        : table(searchParams.get("stype") === "1" ? row + foreign : "");
    } else if (pathname.endsWith("/music_detail.html")) {
      assert.equal(searchParams.get("index"), "42");
      html = detail;
    }
    return { status: 200, url, html };
  };
  const summary = await runScrapePipeline({ root, outRoot, fetchPage, options: { only: ["gitadora"] }, log() {} });
  assert.equal(summary.exitCode, 0);
  assert.equal(calls.length, 7);
  assert.match(calls[3], /music_detail\.html/);
  const snap = path.join(outRoot, "gitadora", "snapshots", summary.results[0].snapshot);
  const latest = JSON.parse(fs.readFileSync(path.join(outRoot, "gitadora", "latest.scores.json"), "utf8"));
  assert.equal(latest.charts[0].score, 958233);
  assert.equal(latest.charts[1].score, undefined);
  assert.equal(JSON.stringify(latest).includes("href"), false);
  assert.equal(summary.results[0].charts_with_score, 1);
  assert.deepEqual(parseSnapshot(snap).scores.charts, latest.charts);
  fs.writeFileSync(path.join(snap, "raw", "gf_1_1.html"), "<h2>Unknown layout</h2>");
  const partial = parseSnapshot(snap);
  assert.equal(partial.status, "ok");
  assert.match(partial.warnings[0], /mismatched detail: gf_1_1/);
  assert.equal(partial.scores.charts[0].skill, 128.56);
  assert.equal(partial.scores.charts[0].score, undefined);
  fs.unlinkSync(path.join(snap, "raw", "dm_1.html"));
  assert.equal(parseSnapshot(snap).status, "suspect");
});

// Keep each mock run in its own snapshot even when test timers are accelerated.
function mockGame(t) {
  t.mock.method(globalThis, "setTimeout", (fn) => setImmediate(fn));
  const outRoot = temp(t);
  const sites = loadSites(root);
  let time = Date.now();
  return async ({ rows = row, onDetail, player = profile, ...opts } = {}) => {
    const calls = [];
    const fetchPage = async (url) => {
      const { pathname, searchParams } = new URL(url);
      if (pathname.endsWith("/music_detail.html")) {
        calls.push(searchParams.get("index"));
        if (onDetail) return onDetail(calls.length, url);
        return { status: 200, url, html: detail };
      }
      const hot = searchParams.get("gtype") === "gf" && searchParams.get("stype") === "1";
      return { status: 200, url, html: pathname.endsWith("/skill.html") ? table(hot ? rows : "") : player };
    };
    const run = await fetchGame({ root, sites, outRoot, fetchPage, log() {}, ...opts });
    const snap = run.snapDir + "-" + time++;
    fs.renameSync(run.snapDir, snap);
    return { calls, run, snap, cache: path.join(outRoot, "_data", "gitadora", "chart-meta.json") };
  };
}

test("incremental detail fetch respects cache identity, limits, skip, force and offline reparse", async (t) => {
  const fetch = mockGame(t);
  const second = row.replace("42", "43").replace("A &amp; B", "Different");
  const first = await fetch({ rows: row + second, maxPages: 1 });
  assert.deepEqual(first.calls, ["42"]);
  assert.equal(fs.existsSync(first.cache), true);
  const next = await fetch({ rows: second + row, maxPages: 1 });
  assert.deepEqual(next.calls, ["43"]);
  assert.equal(next.run.meta.skipped_cached, 1);
  assert.equal(parseSnapshot(next.snap).charts_with_score, 2);
  const warm = await fetch({ rows: row + second });
  assert.deepEqual(warm.calls, []);
  const changed = row.replace("91.83", "91.84");
  const skipped = await fetch({ rows: changed + second, skipMeta: true });
  assert.deepEqual(skipped.calls, []);
  assert.equal(parseSnapshot(skipped.snap).charts_with_score, 1);
  assert.deepEqual((await fetch({ rows: changed, maxPages: 0 })).calls, []);
  const mismatch = await fetch({ rows: changed + second });
  assert.deepEqual(mismatch.calls, ["42"]);
  const parsed = parseSnapshot(mismatch.snap);
  assert.equal(parsed.status, "ok");
  assert.match(parsed.warnings[0], /mismatched/);
  assert.equal(parsed.scores.charts[0].score, undefined);
  assert.equal(parsed.scores.charts[1].score, 958233);
  assert.deepEqual((await fetch({ rows: changed })).calls, ["42"]);
  assert.deepEqual((await fetch({ rows: row.replace("BASS", "GUITAR") })).calls, ["42"]);
  assert.deepEqual((await fetch({ rows: row.replace("EXTREME", "MASTER") })).calls, ["42"]);
  const forced = await fetch({
    forceMeta: true,
    onDetail: () => ({ status: 200, html: detail.replace("958,233", "999,999") }),
  });
  assert.deepEqual(forced.calls, ["42"]);
  assert.equal(parseSnapshot((await fetch()).snap).scores.charts[0].score, 999999);
  assert.equal(parseSnapshot(warm.snap).scores.charts[0].score, 958233);
  assert.deepEqual((await fetch({ player: profile.replace("A &amp; B", "Other") })).calls, ["42"]);
});

test("an empty profile name reuses details without matching a named player", async (t) => {
  const fetch = mockGame(t);
  const player = profile.replace("A &amp; B", "");
  assert.equal(parseProfile(player).player_name, null);
  const first = await fetch({ player });
  assert.deepEqual(first.calls, ["42"]);
  assert.equal(JSON.parse(fs.readFileSync(first.cache, "utf8")).player_name, null);

  const warm = await fetch({ player });
  assert.deepEqual(warm.calls, []);
  assert.equal(warm.run.meta.skipped_cached, 1);
  assert.equal(parseSnapshot(warm.snap).scores.charts[0].score, 958233);
  assert.deepEqual((await fetch()).calls, ["42"]);
  assert.deepEqual((await fetch({ player })).calls, ["42"]);
});

test("optional detail errors are local, while a login redirect still aborts", async (t) => {
  const fetch = mockGame(t);
  const rows = row + row.replace("42", "43").replace("A &amp; B", "Different");
  const partial = await fetch({
    rows,
    onDetail: (i) => i === 1 ? { status: 404, html: "" } : { status: 200, html: "プレーデータがありません" + detail },
  });
  assert.deepEqual(partial.calls, ["42", "43"]);
  const parsed = parseSnapshot(partial.snap);
  assert.equal(parsed.status, "ok");
  assert.equal(parsed.charts_with_score, 1);
  assert.match(parsed.warnings[0], /version_outdated/);
  const failed = await fetch({ onDetail: () => { throw new Error("unexpected"); } });
  assert.equal(failed.run.status, "failed");
  assert.equal(failed.run.abortRun, false);
  const expired = await fetch({ onDetail: () => ({ status: 200, html: '<input type="password">' }) });
  assert.equal(expired.run.status, "login_expired");
  assert.equal(expired.run.abortRun, true);
});

test("a temporary detail error stops optional requests but preserves the four Skill lists", async (t) => {
  const outRoot = temp(t);
  let details = 0;
  const fetchPage = async (url) => {
    const { pathname, searchParams } = new URL(url);
    let html = profile;
    if (pathname.endsWith("/skill.html")) {
      html = table(searchParams.get("gtype") === "gf"
        ? row.replace("42", searchParams.get("stype")) : "");
    } else if (pathname.endsWith("/music_detail.html")) {
      details++;
      html = "<h2>エラー</h2>エラーが発生しました。<br>お手数おかけしますが、時間をおいてもう一度お試しください。";
    }
    return { status: 200, url, html };
  };
  const summary = await runScrapePipeline({ root, outRoot, fetchPage, options: { only: ["gitadora"] }, log() {} });
  assert.equal(details, 1);
  const run = summary.results[0];
  assert.equal(run.status, "ok");
  assert.equal(run.charts_with_score, 0);
  const parsed = parseSnapshot(path.join(outRoot, "gitadora", "snapshots", run.snapshot));
  assert.match(parsed.warnings[0], /Temporary error/);
  assert.deepEqual(parsed.scores.charts.map(c => c.category), ["HOT", "OTHER"]);
  assert.ok(parsed.scores.charts.every(c => c.skill === 128.56 && c.score === undefined));
});

test("a login redirect stops collection without replacing the last good snapshot", async (t) => {
  const outRoot = temp(t);
  fs.mkdirSync(path.join(outRoot, "gitadora"));
  const latest = path.join(outRoot, "gitadora", "latest.scores.json");
  fs.writeFileSync(latest, "{}");
  let count = 0;
  const fetchPage = async (url) => {
    count++;
    return { status: 200, url: count < 3 ? url : "https://p.eagate.573.jp/gate/p/login.html", html: profile };
  };
  const summary = await runScrapePipeline({ root, outRoot, fetchPage, options: { only: ["gitadora"] }, log() {} });
  assert.equal(count, 3);
  assert.equal(summary.results[0].status, "login_expired");
  assert.equal(fs.readFileSync(latest, "utf8"), "{}");
});

test("skip-meta needs only profile and four lists, including a player with no GF records", async (t) => {
  const outRoot = temp(t);
  const fetchPage = async (url) => {
    const { searchParams, pathname } = new URL(url);
    assert.ok(!pathname.endsWith("/music_detail.html"));
    let html = profile.replace("128.56</td><td>0.00", "0.00</td><td>128.56");
    if (searchParams.get("gtype") === "gf") html = "プレーデータがありません";
    if (searchParams.get("gtype") === "dm") {
      html = table(searchParams.get("stype") === "0" ? row.replace("BASS", "DRUM") : "");
    }
    return { status: 200, url, html };
  };
  const summary = await runScrapePipeline({
    root, outRoot, fetchPage, options: { only: ["gitadora"], skipMeta: true }, log() {},
  });
  assert.equal(summary.results[0].status, "ok");
  assert.equal(summary.results[0].charts_parsed, 1);
  assert.equal(summary.results[0].charts_with_score, 0);
  const latest = JSON.parse(fs.readFileSync(path.join(outRoot, "gitadora", "latest.scores.json"), "utf8"));
  assert.equal(latest.charts[0].category, "OTHER");
  assert.equal(latest.charts[0].part, "DRUM");
});
