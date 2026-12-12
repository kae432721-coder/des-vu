/* End-to-end smoke test.
 *
 * Compiles an archive from the fixtures, opens it in a real browser, and
 * checks that it boots, renders, searches, recomputes and collapses shared
 * captions — with no console errors, in both themes and at phone width.
 *
 *   node tests/smoke.mjs
 */
import { chromium } from "playwright";
import { execFileSync } from "node:child_process";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(HERE, "..");
const FIXTURES = join(HERE, "fixtures");

let failures = 0;
function check(label, ok, detail) {
  console.log(`${ok ? "  ok  " : "  FAIL"}  ${label}${ok || !detail ? "" : "\n          " + detail}`);
  if (!ok) failures++;
}

const out = mkdtempSync(join(tmpdir(), "desvu-"));
const archive = join(out, "archive.html");
execFileSync("python3", [
  join(ROOT, "des_vu.py"),
  "-i", FIXTURES, "--me", "Kabir", "--my-alias", "Kabir", "--them", "Ira",
  "-o", archive, "--quiet"
], { stdio: ["ignore", "pipe", "inherit"] });

const browser = await chromium.launch();
const page = await browser.newPage({ viewport: { width: 1340, height: 900 } });
const errors = [];
page.on("console", (m) => { if (m.type() === "error") errors.push(m.text()); });
page.on("pageerror", (e) => errors.push("pageerror: " + e.message));

console.log("\nsmoke: compiled archive\n");

await page.goto("file://" + archive);
await page.waitForFunction(() => window.DV && window.DV.state && window.DV.state.stats, null,
  { timeout: 20000 });
await page.waitForTimeout(400);

const boot = await page.evaluate(() => {
  const s = window.DV.state;
  return {
    messages: s.payload.msgs.length,
    rows: s.rows.length,
    painted: document.querySelectorAll("#dv-rows > *").length,
    sessions: s.stats.temporal.sessions.length,
    tiles: document.querySelectorAll(".dv-tile").length,
    topics: s.stats.topics.list.length,
    signature: s.stats.lexical.signature.them.length,
    loadingHidden: !document.querySelector("#dv-loading").classList.contains("is-on")
  };
});

check("archive boots with messages", boot.messages > 2000, JSON.stringify(boot));
check("progress overlay is dismissed", boot.loadingHidden);
check("virtualised: far fewer nodes than rows",
  boot.painted > 0 && boot.painted < 60 && boot.rows > 1000,
  `${boot.painted} nodes for ${boot.rows} rows`);
check("sessions were clustered", boot.sessions > 100);
check("statistics panels populated",
  boot.tiles === 4 && boot.topics > 0 && boot.signature > 0, JSON.stringify(boot));

/* ---- shared captions collapse and expand ---------------------------------- */

const share = await page.evaluate(async () => {
  const s = window.DV.state;
  // pick the *largest* caption: short shares are deliberately left alone
  let idx = -1, best = 0;
  s.payload.msgs.forEach((m, i) => {
    if ((m[4] & 4) && m[5].length > best) { best = m[5].length; idx = i; }
  });
  if (idx < 0) return { found: false };
  window.DV.jumpToIndex(idx);
  await new Promise((r) => setTimeout(r, 400));
  const row = document.querySelector(`[data-i="${idx}"]`);
  const before = row ? row.innerText : "";
  const btn = row && row.querySelector(".dv-more");
  if (btn) btn.click();
  await new Promise((r) => setTimeout(r, 400));
  const after = document.querySelector(`[data-i="${idx}"]`);
  return {
    found: true,
    label: before,
    collapsedLength: before.length,
    expandedLength: after ? after.innerText.length : 0,
    fullLength: s.payload.msgs[idx][5].length
  };
});

check("a shared reel is collapsed to a label",
  share.found && /sent a reel|sent a post|shared a link/i.test(share.label),
  JSON.stringify({ ...share, label: share.label.slice(0, 80) }));
check("the collapsed form is much shorter than the caption",
  share.found && share.collapsedLength < share.fullLength,
  JSON.stringify({ ...share, label: share.label.slice(0, 80) }));
check("it expands to the full caption on request",
  share.found && share.expandedLength > share.collapsedLength, JSON.stringify(share));

/* ---- the two charts ------------------------------------------------------- */

const charts = await page.evaluate(async () => {
  document.querySelector('[data-panel="cadence"]').click();
  await new Promise((r) => setTimeout(r, 600));
  const stream = document.querySelector("#dv-volume-chart svg");
  const before = document.querySelector("#dv-volume").hidden;
  document.querySelector("#dv-volume-table").click();
  await new Promise((r) => setTimeout(r, 200));
  const toggled = !document.querySelector("#dv-volume").hidden && before;

  document.querySelector('[data-panel="rhythms"]').click();
  await new Promise((r) => setTimeout(r, 900));
  const clock = document.querySelector("#dv-clock svg");
  return {
    streamPaths: stream ? stream.querySelectorAll("path").length : 0,
    streamHits: stream ? stream.querySelectorAll(".dv-g-hit").length : 0,
    tableToggle: toggled,
    clockTracks: clock ? clock.querySelectorAll(".dv-g-track").length : 0,
    clockThem: clock ? clock.querySelectorAll(".dv-g-ring-them").length : 0,
    clockMe: clock ? clock.querySelectorAll(".dv-g-ring-me").length : 0,
    facts: document.querySelectorAll(".dv-factrow dd").length
  };
});

check("volume stream chart draws two bands and a hover target per period",
  charts.streamPaths >= 4 && charts.streamHits > 2, JSON.stringify(charts));
check("the table view is still reachable behind the toggle", charts.tableToggle,
  JSON.stringify(charts));
check("radial clock draws all 24 hours, both speakers",
  charts.clockTracks === 24 && charts.clockThem === 24 && charts.clockMe === 24,
  JSON.stringify(charts));
check("clock keeps the summary figures beside it", charts.facts === 4, JSON.stringify(charts));

await page.evaluate(() => document.querySelector('[data-panel="chronicle"]').click());
await page.waitForTimeout(400);

/* ---- search --------------------------------------------------------------- */

await page.fill("#dv-search", "chai");
await page.waitForTimeout(500);
const hits = await page.evaluate(() => window.DV.state.hits.length);
check("search finds matches", hits > 0, `${hits} hits for "chai"`);
await page.fill("#dv-search", "");
await page.waitForTimeout(400);

/* ---- live recompute ------------------------------------------------------- */

const recompute = await page.evaluate(async () => {
  const before = window.DV.state.stats.cadence.byGap["24h"].all;
  const replyBefore = window.DV.state.stats.cadence.reply.them.medianSec;
  const sel = document.querySelector("#dv-gap");
  sel.value = "12";
  sel.dispatchEvent(new Event("change"));
  await new Promise((r) => setTimeout(r, 2500));
  const s = window.DV.state;
  return {
    gap: s.stats.cadence.gapHours,
    sameSilences: s.stats.cadence.byGap["24h"].all === before,
    replyUnchanged: s.stats.cadence.reply.them.medianSec === replyBefore
  };
});
check("changing the session gap recomputes", recompute.gap === 12, JSON.stringify(recompute));
check("reply speed is independent of the session gap", recompute.replyUnchanged,
  "median reply time moved when only the session gap changed");

/* ---- scroll to the end, both themes, phone width -------------------------- */

await page.evaluate(() => {
  const v = document.querySelector("#dv-viewport");
  v.scrollTop = v.scrollHeight;
});
await page.waitForTimeout(600);
const tail = await page.evaluate(() => document.querySelectorAll("#dv-rows > *").length);
check("still renders after scrolling to the end", tail > 0, `${tail} nodes`);

for (const theme of ["light", "dark"]) {
  await page.evaluate((t) => document.documentElement.setAttribute("data-theme", t), theme);
  await page.waitForTimeout(250);
}
await page.setViewportSize({ width: 390, height: 844 });
await page.waitForTimeout(400);
const mobile = await page.evaluate(() => document.querySelectorAll(".dv-bubble").length);
check("renders at phone width", mobile > 0, `${mobile} bubbles`);

check("no console errors", errors.length === 0, errors.slice(0, 6).join("\n          "));

await browser.close();
console.log(`\n${failures ? `${failures} failure(s)` : "all smoke checks passed"}\n`);
process.exit(failures ? 1 : 0);
