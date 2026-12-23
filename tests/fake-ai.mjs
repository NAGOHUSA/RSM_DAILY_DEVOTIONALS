// Preloaded by tests: replaces fetch with a pretend AI service. FAKE_MODE picks how it behaves.
const ref = (i) => `Psalm ${(i % 150) + 1}:1`;
let n = 0;
const good = (i, t) => `# ${t || `Test Title Number ${i}`}\n\n## Scripture\n\n"Some words of scripture here for a test." \u2014 ${ref(i)}\n\n## Reflection\n\n${"steady ".repeat(200)}\n\n## Prayer\n\n${"we pray ".repeat(20)}\n\n## One-Line Application\n\nStand firm today.`;
globalThis.fetch = async (url) => {
  const who = url.includes("deepseek") ? "deepseek" : url.includes("openai.com") ? "openai" : "groq";
  const mode = process.env.FAKE_MODE || "good";
  const ok = (content) => new Response(JSON.stringify({ choices: [{ message: { content } }] }));
  if (mode === "down") return new Response('{"error":"no credits"}', { status: 402 });
  if (mode === "backup" && who !== "groq") return new Response('{"error":"no credits"}', { status: 402 });
  const i = n++;
  if (mode === "bad-first" && i % 2 === 0) return ok(good(i).replace(ref(i), "Jude 9:99"));
  return ok(good(i));
};
