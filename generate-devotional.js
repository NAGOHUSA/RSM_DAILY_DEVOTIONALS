// generate-devotional.js — Multi-provider DeepSeek → OpenAI → Groq (low-cost daily)
// Node 18+ (global fetch). No external deps.
//
// Keeps a buffer: writes every missing day from DEVOTIONAL_DAYS_BACK ago to DEVOTIONAL_DAYS_AHEAD from today
// (Eastern dates), and never overwrites a day that already exists. GitHub often starts scheduled jobs many
// hours late, so writing days ahead is what guarantees the app has a devotional each morning.
// Set DEVOTIONAL_DATE=YYYY-MM-DD to rewrite one specific day.

import fs from "node:fs/promises";
import path from "node:path";
import { validateDevotional, titleOf, refOf, addDays, easternToday, DATE_FILE } from "./devotional-rules.mjs";

// ===== Provider order (edit via env if you like) =====
const PROVIDERS = (process.env.DEVOTIONAL_PROVIDERS || "deepseek,openai,groq")
  .split(",")
  .map(s => s.trim().toLowerCase())
  .filter(Boolean);

// ===== Common content controls =====
const WORDS_MIN = Number(process.env.DEVOTIONAL_WORDS_MIN || 250);
const WORDS_MAX = Number(process.env.DEVOTIONAL_WORDS_MAX || 350);
const MAX_TOKENS = Number(process.env.DEVOTIONAL_MAX_TOKENS || 500);
const TEMPERATURE = Number(process.env.DEVOTIONAL_TEMPERATURE || 0.7);
const TIMEOUT_MS  = Number(process.env.DEVOTIONAL_TIMEOUT_MS  || 25000);
const MAX_ATTEMPTS_PER_PROVIDER = Number(process.env.DEVOTIONAL_MAX_ATTEMPTS || 2);
const THEME = process.env.DEVO_THEME || "";
const DAYS_AHEAD = Number(process.env.DEVOTIONAL_DAYS_AHEAD || 7);
const DAYS_BACK  = Number(process.env.DEVOTIONAL_DAYS_BACK  || 30);
const ONE_DATE   = (process.env.DEVOTIONAL_DATE || "").trim();
const DIR = path.join(process.cwd(), "devotionals");

// ===== Provider config =====
const DS = {
  apiKey: process.env.DEEPSEEK_API_KEY,
  model:  process.env.DEEPSEEK_MODEL || "deepseek-chat",
  url:    "https://api.deepseek.com/chat/completions",
};

const OA = {
  apiKey: process.env.OPENAI_API_KEY,
  model:  process.env.OPENAI_MODEL || "gpt-4o-mini",
  url:    "https://api.openai.com/v1/chat/completions",
};

const GQ = {
  apiKey: process.env.GROQ_API_KEY,
  model:  process.env.GROQ_MODEL || "openai/gpt-oss-20b",
  // Groq uses an OpenAI-compatible endpoint:
  url:    "https://api.groq.com/openai/v1/chat/completions",
};

// ===== Recent devotionals (2026-11-10) =====
// The model kept circling back to the same themes and verses (8 of 9 early-November posts were about "waiting").
// Near-duplicate posts hurt search ranking and bore readers, so the prompt lists the 60 nearest days to steer away from.
// Uses the days closest to the one being written, so a refilled gap also avoids what follows it.
async function recentDevotionals(dateISO, n = 60) {
  const gap = (d) => Math.abs(Date.parse(d) - Date.parse(dateISO));
  const days = (await fs.readdir(DIR)).filter(f => DATE_FILE.test(f)).map(f => f.slice(0, 10))
    .filter(d => d !== dateISO).sort((a, b) => gap(a) - gap(b)).slice(0, n);
  const out = [];
  for (const d of days) {
    try {
      const md = String(JSON.parse(await fs.readFile(path.join(DIR, `${d}.json`), "utf8")).content_markdown || "");
      if (titleOf(md)) out.push({ title: titleOf(md), ref: refOf(md) });
    } catch { /* skip unreadable file */ }
  }
  return out;
}

// ===== Prompt =====
function devotionalMessages(dateISO, recent = []) {
  const themeLine = THEME ? `Theme: ${THEME}\n` : "";
  const avoidLine = recent.length
    ? "Recent devotionals (do NOT reuse these titles, scripture passages or main themes; pick a different book of the Bible and a fresh topic men face):\n- " + recent.map(d => d.ref ? `${d.title} (${d.ref})` : d.title).join("\n- ") + "\n"
    : "";
  return [
    {
      role: "system",
      content: [
        "You are a concise, pastoral devotional writer.",
        `Write ${WORDS_MIN}-${WORDS_MAX} words total, Markdown only (no HTML).`,
        "Sections in order:",
        "1) Title — ≤8 words.",
        "2) Scripture — exactly ONE verse/passage, ≤50 words quoted, include reference.",
        "3) Reflection — 200–280 words, practical and theologically sound.",
        "4) Prayer — 30–50 words, first-person plural (“we”).",
        "5) One-Line Application — one sentence, ≤12 words.",
        "No prefaces or duplicate sections.",
      ].join(" ")
    },
    {
      role: "user",
      content: [
        `Date: ${dateISO}`,
        themeLine,
        avoidLine,
        "Output using exactly these headers (replace the first line with the devotional's actual title):",
        "# <the title>",
        "",
        "## Scripture",
        "",
        "## Reflection",
        "",
        "## Prayer",
        "",
        "## One-Line Application"
      ].join("\n")
    }
  ];
}

// ===== Utils =====
function sleep(ms) { return new Promise(r => setTimeout(r, ms)); }
function wordCount(s) { return s ? s.trim().split(/\s+/).length : 0; }

async function postJSON(url, body, headers, timeoutMs) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(url, {
      method: "POST",
      signal: controller.signal,
      headers: { "Content-Type": "application/json", ...headers },
      body: JSON.stringify(body),
    });
    const text = await res.text(); // read once
    return { ok: res.ok, status: res.status, text };
  } finally {
    clearTimeout(timer);
  }
}

function parseChatContent(jsonText) {
  try {
    const j = JSON.parse(jsonText);
    return (j.choices?.[0]?.message?.content || "").trim();
  } catch {
    return "";
  }
}

// ===== Provider callers (OpenAI-compatible schema) =====
async function tryDeepSeek(messages) {
  if (!DS.apiKey) throw new Error("MISSING_KEY_DEEPSEEK");
  for (let attempt = 1; attempt <= MAX_ATTEMPTS_PER_PROVIDER; attempt++) {
    const { ok, status, text } = await postJSON(
      DS.url,
      { model: DS.model, messages, temperature: TEMPERATURE, max_tokens: MAX_TOKENS },
      { Authorization: `Bearer ${DS.apiKey}` },
      TIMEOUT_MS
    );
    if (!ok) {
      if (status === 402) throw Object.assign(new Error("DS_402"), { code: "INSUFFICIENT_BALANCE" });
      if (status === 429 || status === 408 || (status >= 500 && status <= 599)) {
        if (attempt < MAX_ATTEMPTS_PER_PROVIDER) {
          const d = 900 * (2 ** (attempt - 1)) + Math.floor(Math.random() * 250);
          console.warn(`[DeepSeek] transient ${status}, retry in ${d}ms`);
          await sleep(d);
          continue;
        }
      }
      throw new Error(`[DeepSeek] error ${status}: ${text}`);
    }
    const content = parseChatContent(text);
    if (!content) throw new Error("[DeepSeek] empty content");
    return { provider: "deepseek", model: DS.model, content };
  }
  throw new Error("[DeepSeek] exhausted retries");
}

async function tryOpenAI(messages) {
  if (!OA.apiKey) throw new Error("MISSING_KEY_OPENAI");
  for (let attempt = 1; attempt <= MAX_ATTEMPTS_PER_PROVIDER; attempt++) {
    const { ok, status, text } = await postJSON(
      OA.url,
      { model: OA.model, messages, temperature: TEMPERATURE, max_tokens: MAX_TOKENS },
      { Authorization: `Bearer ${OA.apiKey}` },
      TIMEOUT_MS
    );
    if (!ok) {
      if (status === 402) throw Object.assign(new Error("OA_402"), { code: "INSUFFICIENT_BALANCE" });
      if (status === 429 || status === 408 || (status >= 500 && status <= 599)) {
        if (attempt < MAX_ATTEMPTS_PER_PROVIDER) {
          const d = 900 * (2 ** (attempt - 1)) + Math.floor(Math.random() * 250);
          console.warn(`[OpenAI] transient ${status}, retry in ${d}ms`);
          await sleep(d);
          continue;
        }
      }
      throw new Error(`[OpenAI] error ${status}: ${text}`);
    }
    const content = parseChatContent(text);
    if (!content) throw new Error("[OpenAI] empty content");
    return { provider: "openai", model: OA.model, content };
  }
  throw new Error("[OpenAI] exhausted retries");
}

async function tryGroq(messages) {
  if (!GQ.apiKey) throw new Error("MISSING_KEY_GROQ");
  for (let attempt = 1; attempt <= MAX_ATTEMPTS_PER_PROVIDER; attempt++) {
    const { ok, status, text } = await postJSON(
      GQ.url,
      // gpt-oss models spend part of the limit on reasoning, so they need more room than the others.
      GQ.model.startsWith("openai/gpt-oss")
        ? { model: GQ.model, messages, temperature: TEMPERATURE, max_tokens: MAX_TOKENS + 1500, reasoning_effort: "low" }
        : { model: GQ.model, messages, temperature: TEMPERATURE, max_tokens: MAX_TOKENS },
      { Authorization: `Bearer ${GQ.apiKey}` },
      TIMEOUT_MS
    );
    if (!ok) {
      if (status === 402) throw Object.assign(new Error("GQ_402"), { code: "INSUFFICIENT_BALANCE" });
      if (status === 429 || status === 408 || (status >= 500 && status <= 599)) {
        if (attempt < MAX_ATTEMPTS_PER_PROVIDER) {
          const d = 900 * (2 ** (attempt - 1)) + Math.floor(Math.random() * 250);
          console.warn(`[Groq] transient ${status}, retry in ${d}ms`);
          await sleep(d);
          continue;
        }
      }
      throw new Error(`[Groq] error ${status}: ${text}`);
    }
    const content = parseChatContent(text);
    if (!content) throw new Error("[Groq] empty content");
    return { provider: "groq", model: GQ.model, content };
  }
  throw new Error("[Groq] exhausted retries");
}

// ===== Main =====
const CALLERS = { deepseek: tryDeepSeek, openai: tryOpenAI, groq: tryGroq };
const TRIES_PER_PROVIDER = 2; // a draft that breaks the rules gets one more try before the next provider
const providerProblems = new Map();

async function exists(file) { return fs.access(file).then(() => true, () => false); }

async function datesToWrite() {
  if (ONE_DATE) {
    if (!DATE_FILE.test(`${ONE_DATE}.json`)) throw new Error(`DEVOTIONAL_DATE must be YYYY-MM-DD, got "${ONE_DATE}"`);
    return [ONE_DATE];
  }
  const today = easternToday();
  const order = [];
  for (let i = 0; i <= DAYS_AHEAD; i++) order.push(addDays(today, i)); // today first: it matters most
  for (let i = 1; i <= DAYS_BACK; i++) order.push(addDays(today, -i));
  const missing = [];
  for (const d of order) if (!(await exists(path.join(DIR, `${d}.json`)))) missing.push(d);
  return missing;
}

async function writeDay(dateISO) {
  const recent = await recentDevotionals(dateISO);
  const messages = devotionalMessages(dateISO, recent);
  for (const p of PROVIDERS) {
    const call = CALLERS[p];
    if (!call) { console.warn(`Unknown provider "${p}" - skipping`); continue; }
    if (providerProblems.has(p)) continue; // already failed in this run; don't ask again for every day
    for (let t = 1; t <= TRIES_PER_PROVIDER; t++) {
      let result;
      try { result = await call(messages); }
      catch (e) {
        const why = `${e.code || ""} ${e.message}`.trim().replace(/\s+/g, " ").slice(0, 200);
        console.warn(`::warning title=Devotional AI provider ${p} failed::${why}`);
        providerProblems.set(p, why);
        break;
      }
      const problems = validateDevotional(result.content, recent);
      if (!problems.length) { await writeResult(result, dateISO); return true; }
      console.warn(`${dateISO}: ${p} draft ${t} rejected: ${problems.join("; ")}`);
    }
  }
  return false;
}

async function main() {
  const dates = await datesToWrite();
  if (!dates.length) { console.log("Every day in the window is already written."); return; }
  console.log(`Writing ${dates.length} day(s): ${dates.join(", ")}`);
  const failed = [];
  for (const d of dates) if (!(await writeDay(d))) failed.push(d);
  if (failed.length) {
    // Days that did succeed are still committed; check-devotionals.mjs raises the alarm if the buffer runs low.
    console.error(`::error title=Devotionals not written::${failed.join(", ")}`);
    if (failed.length === dates.length) process.exitCode = 1;
  }
}

async function writeResult({ provider, model, content }, dateISO) {
  const wc = wordCount(content);
  const outPath = path.join(DIR, `${dateISO}.json`);
  const payload = {
    date: dateISO,
    provider,
    model,
    max_tokens: MAX_TOKENS,
    temperature: TEMPERATURE,
    words: wc,
    theme: THEME || null,
    content_markdown: content,
    meta: {
      version: "multi-provider-ds-oa-gq-1",
      constraints: {
        scripture_quote_words_max: 50,
        total_words_target: [WORDS_MIN, WORDS_MAX],
      }
    }
  };
  await fs.writeFile(outPath, JSON.stringify(payload, null, 2), "utf-8");
  console.log(`✅ Wrote ${outPath} via ${provider}/${model} (${wc} words)`);
}

main().catch((err) => {
  console.error("❌ Generation failed:", err);
  process.exit(1);
});
