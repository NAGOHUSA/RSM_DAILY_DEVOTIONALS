// devotional-rules.mjs - shared by generate-devotional.js and check-devotionals.mjs. No dependencies.

export const DATE_FILE = /^\d{4}-\d{2}-\d{2}\.json$/;

export function easternToday(now = new Date()) {
  return now.toLocaleDateString("en-CA", { timeZone: "America/New_York" });
}
export function addDays(ymd, n) {
  const d = new Date(`${ymd}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}

// Number of chapters in each book, so an invented reference such as "Jude 4:12" is caught.
const CHAPTERS = {
  Genesis: 50, Exodus: 40, Leviticus: 27, Numbers: 36, Deuteronomy: 34, Joshua: 24, Judges: 21, Ruth: 4,
  "1 Samuel": 31, "2 Samuel": 24, "1 Kings": 22, "2 Kings": 25, "1 Chronicles": 29, "2 Chronicles": 36,
  Ezra: 10, Nehemiah: 13, Esther: 10, Job: 42, Psalm: 150, Psalms: 150, Proverbs: 31, Ecclesiastes: 12,
  "Song of Solomon": 8, "Song of Songs": 8, Isaiah: 66, Jeremiah: 52, Lamentations: 5, Ezekiel: 48, Daniel: 12,
  Hosea: 14, Joel: 3, Amos: 9, Obadiah: 1, Jonah: 4, Micah: 7, Nahum: 3, Habakkuk: 3, Zephaniah: 3, Haggai: 2,
  Zechariah: 14, Malachi: 4, Matthew: 28, Mark: 16, Luke: 24, John: 21, Acts: 28, Romans: 16,
  "1 Corinthians": 16, "2 Corinthians": 13, Galatians: 6, Ephesians: 6, Philippians: 4, Colossians: 4,
  "1 Thessalonians": 5, "2 Thessalonians": 3, "1 Timothy": 6, "2 Timothy": 4, Titus: 3, Philemon: 1, Hebrews: 13,
  James: 5, "1 Peter": 5, "2 Peter": 3, "1 John": 5, "2 John": 1, "3 John": 1, Jude: 1, Revelation: 22,
};
const BOOKS = Object.keys(CHAPTERS).sort((a, b) => b.length - a.length).join("|");
const REF = new RegExp(`(?<![A-Za-z0-9])(${BOOKS})\\s(\\d{1,3}):(\\d{1,3})(?:[-\u2013]\\d{1,3})?`);

export function titleOf(md) {
  return ((String(md).match(/^#\s+(.+)$/m) || [])[1] || "").replace(/[*_"\u201c\u201d]/g, "").trim();
}
function section(md, name) {
  const m = String(md).match(new RegExp(`^##\\s+${name}\\s*\\n([\\s\\S]*?)(?=^##\\s|$(?![\\s\\S]))`, "mi"));
  return m ? m[1].trim() : "";
}
export function refOf(md) {
  const m = section(md, "Scripture").match(REF);
  return m ? m[0] : "";
}
const words = (s) => (s.trim() ? s.trim().split(/\s+/).length : 0);
const norm = (s) => s.toLowerCase().replace(/[^a-z0-9 ]/g, "").replace(/\s+/g, " ").trim();

/** Returns a list of problems; empty means the draft can be published. `recent` = [{title, ref}]. */
export function validateDevotional(md, recent = []) {
  const problems = [];
  const text = String(md || "").trim();
  const title = titleOf(text);
  if (!text.startsWith("# ")) problems.push("does not start with a title");
  if (!title || /^<|^title$/i.test(title)) problems.push("no real title");
  else if (words(title) > 12) problems.push("title too long");
  for (const [name, min] of [["Scripture", 5], ["Reflection", 120], ["Prayer", 15], ["One-Line Application", 3]]) {
    const n = words(section(text, name));
    if (n < min) problems.push(`${name} missing or too short (${n} words)`);
  }
  const m = section(text, "Scripture").match(REF);
  if (!m) problems.push("no recognizable Bible reference");
  else if (+m[2] < 1 || +m[2] > CHAPTERS[m[1]] || +m[3] < 1) problems.push(`reference does not exist: ${m[0]}`);
  const application = section(text, "One-Line Application");
  if (application && !/[.!?\u201d")*]$/.test(application)) problems.push("ends mid-sentence");
  if (words(text) > 650) problems.push("too long");
  if (/<\/?[a-z][^>]*>|```|as an ai|language model/i.test(text)) problems.push("contains code or AI boilerplate");
  if (title && recent.some((d) => norm(d.title) === norm(title))) problems.push(`title already used recently: ${title}`);
  if (m && recent.slice(0, 14).some((d) => d.ref && d.ref === m[0])) problems.push(`scripture already used recently: ${m[0]}`);
  return problems;
}
