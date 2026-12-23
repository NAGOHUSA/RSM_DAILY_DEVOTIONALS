// check-devotionals.mjs - what readers actually get, checked from the outside. Used by content-watch.yml.
// Prints a Markdown report and writes problems to PROBLEMS_FILE (empty file = all good). No dependencies.
import fs from "node:fs/promises";
import { addDays, easternToday, validateDevotional } from "./devotional-rules.mjs";

const RAW = process.env.RAW_BASE || "https://raw.githubusercontent.com/NAGOHUSA/RSM_DAILY_DEVOTIONALS/main/";
const SITE = process.env.SITE_BASE || "https://rocksolidman.org/";
const MIN_DAYS_READY = Number(process.env.MIN_DAYS_READY || 3);
const problems = [], good = [];

async function get(url) {
  let last;
  for (let i = 0; i < 3; i++) {
    try {
      const r = await fetch(url, { signal: AbortSignal.timeout(20000), headers: { "Cache-Control": "no-cache" } });
      if (r.ok || r.status === 404) return { status: r.status, text: await r.text() };
      last = `HTTP ${r.status}`;
    } catch (e) { last = e.message; }
    await new Promise((f) => setTimeout(f, 3000 * (i + 1)));
  }
  return { status: 0, text: "", error: last };
}

async function devotional(day) {
  const r = await get(`${RAW}devotionals/${day}.json`);
  if (r.status === 404) return "missing";
  if (r.status !== 200) return `could not be loaded (${r.error})`;
  try {
    const bad = validateDevotional(JSON.parse(r.text).content_markdown);
    return bad.length ? `has a problem: ${bad.join("; ")}` : "";
  } catch { return "is not readable"; }
}

const today = easternToday();
const now = await devotional(today);
if (now) problems.push(`Today's devotional (${today}) is ${now === "missing" ? "missing" : `there but ${now}`}. The app shows the last one instead.`);
else good.push(`Today's devotional (${today}) is ready.`);

let ready = 0;
while (ready < 14 && !(await devotional(addDays(today, ready + 1)))) ready++;
if (ready < MIN_DAYS_READY) problems.push(`Only ${ready} day(s) of devotionals are written ahead (normally 7). Most likely an AI account is out of credit: check DeepSeek, then OpenAI and Groq.`);
else good.push(`${ready} days are written ahead.`);

for (const [name, page] of [["Home page", ""], ["Daily Word page", "devotional.html"], ["Events page", "events.html"], ["Merch page", "merch/"]]) {
  const r = await get(SITE + page);
  if (r.status !== 200) problems.push(`${name} is not loading (${r.status || r.error}): ${SITE}${page}`);
  else good.push(`${name} loads.`);
}

for (const [name, file] of [["Events list", "calendar-events.json"], ["Podcast list", "podcast-episodes.json"]]) {
  const r = await get(SITE + file);
  try { JSON.parse(r.text); good.push(`${name} is readable.`); }
  catch { problems.push(`${name} (${file}) can't be read, so the app can't show it.`); }
}

// The pages can load and still be old: publishing to Firebase failed unnoticed from Dec 8 to Dec 23, 2026.
{
  const r = await get(`${SITE}blog/posts.json`);
  let latest = "";
  try { latest = JSON.parse(r.text).posts[0].date; } catch { /* reported below */ }
  if (!latest) problems.push("The website's devotional list can't be read.");
  else if (latest < addDays(today, -1)) problems.push(`The website has not updated since ${latest}. Publishing to Firebase is probably failing: see "Deploy to Firebase Hosting" under Actions.`);
  else good.push(`The website is up to date (latest devotional page ${latest}).`);
}

const report = (problems.length ? `**Needs attention**\n\n${problems.map((p) => `- ${p}`).join("\n")}\n\n` : "") + `**Working**\n\n${good.map((g) => `- ${g}`).join("\n")}\n`;
console.log(report);
if (process.env.PROBLEMS_FILE) await fs.writeFile(process.env.PROBLEMS_FILE, problems.length ? report : "");
