// Run: node --test tests/*.test.mjs   (no network, no keys)
import { test } from "node:test";
import assert from "node:assert/strict";
import { cpSync, mkdtempSync, readdirSync, readFileSync, writeFileSync, existsSync, rmSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { tmpdir } from "node:os";
import path from "node:path";
import { addDays, easternToday, validateDevotional, refOf } from "../devotional-rules.mjs";

const ROOT = path.resolve(import.meta.dirname, "..");
const today = easternToday();
function sandbox() {
  const dir = mkdtempSync(path.join(tmpdir(), "rsm-"));
  for (const f of ["generate-devotional.js", "generate-blog.js", "devotional-rules.mjs", "devotionals", "blog", "videos.html", "sitemap.xml", "tests"]) cpSync(path.join(ROOT, f), path.join(dir, f), { recursive: true });
  for (const f of readdirSync(path.join(dir, "devotionals"))) if (f.slice(0, 10) > addDays(today, -3)) rmSync(path.join(dir, "devotionals", f));
  return dir;
}
function run(dir, script, env = {}) {
  return spawnSync(process.execPath, ["--import", "./tests/fake-ai.mjs", script], { cwd: dir, encoding: "utf8",
    env: { PATH: process.env.PATH, DEEPSEEK_API_KEY: "x", OPENAI_API_KEY: "x", GROQ_API_KEY: "x", DEVOTIONAL_DAYS_BACK: "3", ...env } });
}
const has = (dir, d) => existsSync(path.join(dir, "devotionals", `${d}.json`));
const read = (dir, d) => JSON.parse(readFileSync(path.join(dir, "devotionals", `${d}.json`), "utf8"));

test("fills today, the week ahead and recent gaps, then does nothing", () => {
  const dir = sandbox();
  assert.equal(run(dir, "generate-devotional.js").status, 0);
  for (let i = -2; i <= 7; i++) assert.ok(has(dir, addDays(today, i)), `day ${i}`);
  assert.ok(!has(dir, addDays(today, 8)));
  assert.match(run(dir, "generate-devotional.js").stdout, /already written/);
});
test("never overwrites an existing day, unless that day is asked for", () => {
  const dir = sandbox();
  run(dir, "generate-devotional.js");
  const f = path.join(dir, "devotionals", `${today}.json`);
  writeFileSync(f, JSON.stringify({ ...read(dir, today), marker: "kept" }));
  run(dir, "generate-devotional.js");
  assert.equal(read(dir, today).marker, "kept");
  assert.equal(run(dir, "generate-devotional.js", { DEVOTIONAL_DATE: today }).status, 0);
  assert.equal(read(dir, today).marker, undefined);
});
test("rejects bad drafts and tries again", () => {
  const dir = sandbox();
  const r = run(dir, "generate-devotional.js", { FAKE_MODE: "bad-first" });
  assert.equal(r.status, 0);
  assert.match(r.stderr, /reference does not exist: Jude 9:99/);
  for (let i = 0; i <= 7; i++) assert.ok(!refOf(read(dir, addDays(today, i)).content_markdown).startsWith("Jude 9"));
});
test("falls through to the last provider", () => {
  const dir = sandbox();
  assert.equal(run(dir, "generate-devotional.js", { FAKE_MODE: "backup" }).status, 0);
  assert.equal(read(dir, today).provider, "groq");
});
test("reports failure and writes nothing when every provider is down", () => {
  const dir = sandbox();
  const r = run(dir, "generate-devotional.js", { FAKE_MODE: "down" });
  assert.equal(r.status, 1);
  assert.ok(!has(dir, today));
});
test("blog publishes today but not tomorrow", () => {
  const dir = sandbox();
  run(dir, "generate-devotional.js");
  assert.equal(run(dir, "generate-blog.js").status, 0);
  assert.ok(existsSync(path.join(dir, "blog", today)));
  assert.ok(!existsSync(path.join(dir, "blog", addDays(today, 1))));
  for (const f of ["blog/index.html", "blog/posts.json", "blog/feed.xml", "sitemap.xml"]) {
    const s = readFileSync(path.join(dir, f), "utf8");
    assert.ok(s.includes(today) && !s.includes(addDays(today, 1)), f);
  }
});
test("Eastern date is right around midnight and daylight saving", () => {
  assert.equal(easternToday(new Date("2026-12-24T04:59:00Z")), "2026-12-23");
  assert.equal(easternToday(new Date("2026-12-24T05:01:00Z")), "2026-12-24");
  assert.equal(easternToday(new Date("2027-07-01T04:01:00Z")), "2027-07-01");
  assert.equal(addDays("2026-12-31", 1), "2027-01-01");
});
test("a repeated title is rejected", () => {
  const md = read(ROOT, "2026-12-22").content_markdown;
  assert.deepEqual(validateDevotional(md), []);
  assert.match(validateDevotional(md, [{ title: "The strength of a kept promise", ref: "" }]).join(), /already used/);
});
