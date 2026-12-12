/* Parser parity.
 *
 * dés vu parses the same three export formats twice: once in Python for the
 * command line, once in JavaScript for the browser. That duplication is a
 * deliberate compromise — there is no way to run one parser in both places
 * without a dependency — so this test is the thing that keeps the two honest.
 * It runs both over identical fixtures and fails if a single message differs.
 *
 *   node tests/parity.mjs
 */
import { chromium } from "playwright";
import { execFileSync } from "node:child_process";
import { readFileSync, readdirSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(HERE, "..");
const FIXTURES = join(HERE, "fixtures");
const ME = ["Kabir"];

let failures = 0;
function check(label, ok, detail) {
  console.log(`${ok ? "  ok  " : "  FAIL"}  ${label}${ok || !detail ? "" : "\n          " + detail}`);
  if (!ok) failures++;
}

/* ---- the Python side ----------------------------------------------------- */

const out = mkdtempSync(join(tmpdir(), "desvu-"));
const pyJson = join(out, "py.json");
execFileSync("python3", [
  join(ROOT, "des_vu.py"),
  "-i", FIXTURES,
  "--me", ...ME,
  "--json", pyJson,
  "-o", join(out, "py.html"),
  "--quiet"
], { stdio: ["ignore", "pipe", "inherit"] });
const py = JSON.parse(readFileSync(pyJson, "utf8"));

/* ---- the JavaScript side, in a real browser ------------------------------
   engine.js uses DOMParser for the HTML formats, which only exists in a
   browser, so the parser is exercised where it actually runs rather than
   against a DOM shim that might behave differently. */

const names = readdirSync(FIXTURES)
  .filter((n) => /\.(txt|html|json)$/i.test(n))
  .sort();
const files = names.map((name) => ({ name, content: readFileSync(join(FIXTURES, name), "utf8") }));

const browser = await chromium.launch();
const page = await browser.newPage();
await page.goto("about:blank");
await page.addScriptTag({ path: join(ROOT, "assets", "engine.js") });
const js = await page.evaluate(
  ([files, me]) => window.DesVuEngine.ingest(files, { me, source: "browser" }),
  [files, ME]
);
await browser.close();

/* ---- compare -------------------------------------------------------------- */

console.log(`\nparity: ${names.length} fixtures\n`);

check("message count matches",
  py.msgs.length === js.msgs.length,
  `python ${py.msgs.length} vs browser ${js.msgs.length}`);

const byFile = (p) => Object.fromEntries(p.bundles.map((b) => [b.file, [b.parsed, b.added, b.dups]]));
const pf = byFile(py), jf = byFile(js);
for (const name of names) {
  check(`${name}: parsed/kept/duplicates`,
    JSON.stringify(pf[name]) === JSON.stringify(jf[name]),
    `python ${JSON.stringify(pf[name])} vs browser ${JSON.stringify(jf[name])}`);
}

/* Compare the resolved message tuples rather than the raw rows: the name
   table can be indexed in a different order without anything being wrong. */
const tuples = (p) => p.msgs.map((m) => [m[0], m[1], m[3], m[4], p.names[m[2]], m[5]].join("\u0001"));
const pt = tuples(py), jt = tuples(js);

let firstDiff = -1;
for (let i = 0; i < Math.min(pt.length, jt.length); i++) {
  if (pt[i] !== jt[i]) { firstDiff = i; break; }
}
check("every message identical (timestamp, side, platform, flags, sender, text)",
  firstDiff === -1 && pt.length === jt.length,
  firstDiff === -1 ? "" :
    `first difference at index ${firstDiff}\n          python : ${JSON.stringify(pt[firstDiff]).slice(0, 180)}\n          browser: ${JSON.stringify(jt[firstDiff]).slice(0, 180)}`);

/* ---- behaviours the parsers must agree on --------------------------------- */

const shares = py.msgs.filter((m) => m[4] & 4);
check("shared reels and posts are flagged", shares.length > 0, "no message carried the share flag");
check("browser agrees on the share count",
  shares.length === js.msgs.filter((m) => m[4] & 4).length);

const longNonShare = py.msgs.filter((m) => m[5].length > 280 && !(m[4] & 4));
check("a long typed message is not mistaken for a share", longNonShare.length > 0);

const oks = py.msgs.filter((m) => m[5] === "ok");
check("same-minute duplicates from different senders survive",
  oks.length === 3, `expected 3 plain "ok" messages, got ${oks.length}`);

check("no system notice leaked into a message body",
  !py.msgs.some((m) => /end-to-end encrypted|changed the subject/i.test(m[5])));

check("media placeholders are flagged",
  py.msgs.some((m) => m[4] & 1));

check("Instagram mojibake is repaired",
  py.msgs.some((m) => m[3] === 1 && /\p{Extended_Pictographic}/u.test(m[5])) &&
  !py.msgs.some((m) => /ð\u009f/.test(m[5])),
  "emoji from the Instagram JSON export are still double-encoded");

console.log(`\n${failures ? `${failures} failure(s)` : "all parity checks passed"}\n`);
process.exit(failures ? 1 : 0);
