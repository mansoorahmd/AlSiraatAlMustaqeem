// Proof-read our Ḥafṣ text: three digital Ḥafṣ texts compared strictly, word by word.
//
//   seg     quran.db word_segments, joined per word (Quranic Arabic Corpus)   → what a word shows
//   verse   quran.db verses.text_uthmani, tokenised as tokenizeVerse does     → what an āyah shows
//   kfgqpc  sources/kfgqpc hafsData_v18 (King Fahd Complex, Madinah muṣḥaf)   → the outside witness
//
// Strict: every letter and every mark must match, once each text's encoding is mapped to one
// notation (the three write sukun, tanwin, the hamza before a long ā and the small letters with
// different characters). Pause marks are left out here: they are not part of a word.
// quran.db is read-only. Results: table hafs_proof in sources/qiraat-test.db.
//
//   node --no-warnings corpus-core/scripts/hafs-proof.mjs

import { DatabaseSync } from "node:sqlite";
import { readFileSync } from "node:fs";

const TEST = "sources/qiraat-test.db";
const isLetter = (ch) => /[ءا-غف-يٱ]/.test(ch);
const HAS_LETTER = /[ء-يٱ]/;

// marks → one notation. ours = seg and verse (Tanzil-style), kfgqpc = the Complex's font encoding
const COMMON = {
  "َ": "a", "ُ": "u", "ِ": "i", "ّ": "shadda", "ٰ": "dagger-alif",
  "ٓ": "madda", "ٔ": "hamza", "ٕ": "hamza-below",
  "ً": "an", "ٌ": "un", "ٍ": "in",
  "ۥ": "small-waw", "ۦ": "small-yeh", "ۧ": "small-yeh", "ۨ": "small-noon",
  "ۢ": "mim", "ۭ": "mim", "۠": "zero-rect", "ۜ": "small-seen",
  "ۣ": "low-seen", "۪": "low-dot", "۫": "high-dot", "۬": "filled-dot", "ۤ": "long-madda",
};
const MARKS = {
  ours: { ...COMMON, "ْ": "sukun", "۟": "silent" },
  kfgqpc: { ...COMMON, "ۡ": "sukun", "ْ": "silent", "ٗ": "an", "ٞ": "un", "ٖ": "in" },
  // the Cairo 1924 text as Corpus Coranicum encodes it (the reference of the at-Taysir dataset)
  cairo: { ...COMMON, "ۡ": "sukun", "ْ": "sukun", "۟": "silent", "ࣰ": "an", "ࣱ": "un", "ࣲ": "in",
    "ࣳ": "small-waw", "ٜ": "low-dot" },
};
const unknown = new Map();

function clusters(text, enc) {
  const s = (text ?? "").normalize("NFD")
    .replace(/ی/g, "ي").replace(/ک/g, "ك").replace(/ھ/g, "ه")   // Persian-style letters (Cairo file)
    .replace(/[\s ٠-٩ۖ-ۛ۞۩‌-‏]/g, "")   // spaces, digits, pause marks
    .replace(/ۜ+$/, "");                                                        // a sakta at the word's end
  const raw = [];
  for (const ch of s) {
    if (ch === "ـ") { raw.push({ c: "_", m: [] }); continue; }
    if (isLetter(ch)) { raw.push({ c: ch === "ى" ? "ي" : ch, m: [] }); continue; }   // ى and ي are one letter here
    const t = MARKS[enc][ch];
    if (!t) { unknown.set(ch, (unknown.get(ch) ?? 0) + 1); continue; }
    if (!raw.length) raw.push({ c: "^", m: [] });
    raw[raw.length - 1].m.push(t);
  }
  // a tatweel is only a seat: with a hamza it is the letter ء, otherwise its marks belong to the letter before
  const seated = [];
  for (const u of raw) {
    if (u.c !== "_") { seated.push(u); continue; }
    if (u.m.includes("hamza") || u.m.includes("hamza-below")) seated.push({ c: "ء", m: u.m.filter((x) => !x.startsWith("hamza")) });
    else if (seated.length) seated[seated.length - 1].m.push(...u.m);
  }
  // hamza + long ā: ءَا (seg), ـَٔا (verse), أٓ (kfgqpc) are one thing
  const out = [];
  for (let k = 0; k < seated.length; k++) {
    const u = seated[k], n = seated[k + 1];
    if (u.c === "ا" && u.m.includes("hamza") && u.m.includes("madda")) {
      out.push({ c: "ءا", m: u.m.filter((x) => x !== "hamza" && x !== "madda" && x !== "a") });
    } else if (u.c === "ء" && u.m.length === 1 && u.m[0] === "a" && n && n.c === "ا" && !n.m.some((x) => x.startsWith("hamza"))) {
      out.push({ c: "ءا", m: n.m }); k++;
    } else out.push(u);
  }
  for (const u of out) {
    // tanwin before ب: the Complex writes a short vowel and a small mim, the others tanwin and a small mim
    if (u.m.includes("mim")) u.m = u.m.map((x) => ({ a: "an", u: "un", i: "in" })[x] ?? x);
    u.m = [...new Set(u.m)].sort();
  }
  return out;
}
const key = (cl) => cl.map((u) => `${u.c}[${u.m.join(",")}]`).join(" ");
const lettersOf = (cl) => cl.map((u) => u.c).join("");

// what differs between two words, as a short signature
function signature(a, b) {
  if (lettersOf(a) !== lettersOf(b)) return "letters";
  const parts = new Set();
  for (let k = 0; k < a.length; k++) {
    const x = a[k].m.filter((t) => !b[k].m.includes(t)), y = b[k].m.filter((t) => !a[k].m.includes(t));
    if (x.length || y.length) parts.add(`${x.join("+") || "∅"} → ${y.join("+") || "∅"}`);
  }
  return [...parts].sort().join(" ; ");
}

// ── the three texts, per āyah ───────────────────────────────────────────────
const q = new DatabaseSync("quran.db", { readOnly: true });
const order = q.prepare("SELECT verse_key, chapter_id, verse_number, text_uthmani FROM verses ORDER BY id").all();
const seg = new Map(), verse = new Map(), kf = new Map();
for (const s of q.prepare("SELECT verse_key, word_position, form_arabic FROM word_segments ORDER BY verse_key, word_position, segment_number").iterate()) {
  if (!seg.has(s.verse_key)) seg.set(s.verse_key, []);
  const ws = seg.get(s.verse_key);
  if (ws[s.word_position - 1] === undefined) ws[s.word_position - 1] = "";
  ws[s.word_position - 1] += s.form_arabic ?? "";
}
for (const v of order) verse.set(v.verse_key, v.text_uthmani.trim().split(/\s+/u).filter((t) => HAS_LETTER.test(t)));
q.close();
for (const r of JSON.parse(readFileSync("sources/kfgqpc/hafs/data/hafsData_v18.json", "utf8").replace(/^﻿/, "")))
  kf.set(`${r.sora}:${r.aya_no}`, String(r.aya_text).split(/[\s ]+/u).filter((t) => HAS_LETTER.test(t)));

// ── compare two texts ───────────────────────────────────────────────────────
// Words are paired by position; where an āyah's word counts differ, a word of one text is matched
// to two of the other when their letters join up, and recorded as a boundary.
function compare(nameA, A, encA, nameB, B, encB) {
  const rows = [];
  let words = 0, same = 0;
  for (const { verse_key: vk } of order) {
    const a = A.get(vk) ?? [], b = B.get(vk) ?? [];
    let i = 0, j = 0;
    while (i < a.length || j < b.length) {
      if (i >= a.length || j >= b.length) { rows.push({ vk, pos: i + 1, a: a[i] ?? "", b: b[j] ?? "", sig: "unpaired" }); i++; j++; continue; }
      const ca = clusters(a[i], encA), cb = clusters(b[j], encB);
      if (a.length !== b.length && lettersOf(ca) !== lettersOf(cb)) {
        const ca2 = a[i + 1] !== undefined ? clusters(a[i] + a[i + 1], encA) : null, cb2 = b[j + 1] !== undefined ? clusters(b[j] + b[j + 1], encB) : null;
        if (cb2 && lettersOf(ca) === lettersOf(cb2)) { rows.push({ vk, pos: i + 1, a: a[i], b: `${b[j]} ${b[j + 1]}`, sig: key(ca) === key(cb2) ? "boundary" : `boundary ; ${signature(ca, cb2)}` }); words++; i++; j += 2; continue; }
        if (ca2 && lettersOf(ca2) === lettersOf(cb)) { rows.push({ vk, pos: i + 1, a: `${a[i]} ${a[i + 1]}`, b: b[j], sig: key(ca2) === key(cb) ? "boundary" : `boundary ; ${signature(ca2, cb)}` }); words += 2; i += 2; j++; continue; }
        // a word one text lacks, or two words written as one with other letters (أَن لَّن / أَلَّن): resync on the next word
        const L = (x, enc) => (x === undefined ? null : lettersOf(clusters(x, enc)));
        if (L(a[i + 1], encA) === lettersOf(cb)) { rows.push({ vk, pos: i + 1, a: a[i], b: "", sig: `missing in ${nameB}` }); i++; continue; }
        if (L(b[j + 1], encB) === lettersOf(ca)) { rows.push({ vk, pos: i + 1, a: "", b: b[j], sig: `missing in ${nameA}` }); j++; continue; }
        if (a.length > b.length && L(a[i + 2], encA) === L(b[j + 1], encB)) { rows.push({ vk, pos: i + 1, a: `${a[i]} ${a[i + 1]}`, b: b[j], sig: "boundary, written otherwise" }); words += 2; i += 2; j++; continue; }
      }
      words++;
      if (key(ca) === key(cb)) same++; else rows.push({ vk, pos: i + 1, a: a[i], b: b[j], sig: signature(ca, cb) });
      i++; j++;
    }
  }
  return { pair: `${nameA} / ${nameB}`, words, same, rows };
}

// the Cairo 1924 reference, one row per word in the at-Taysir CSV (two words are missing there)
const cairo = new Map();
for (const l of readFileSync("sources/corpus-coranicum-variants/data/taisir_variants.csv", "utf8").replace(/^﻿/, "").split(/\r?\n/).slice(1)) {
  if (!l) continue; const f = l.split(","), k = `${+f[0]}:${+f[1]}`;
  if (!cairo.has(k)) cairo.set(k, []);
  cairo.get(k).push(f[4]);
}

const runs = [
  compare("seg", seg, "ours", "cairo", cairo, "cairo"),
  compare("seg", seg, "ours", "verse", verse, "ours"),
  compare("seg", seg, "ours", "kfgqpc", kf, "kfgqpc"),
  compare("verse", verse, "ours", "kfgqpc", kf, "kfgqpc"),
];

const t = new DatabaseSync(TEST);
t.exec("DROP TABLE IF EXISTS hafs_proof; CREATE TABLE hafs_proof (pair TEXT, verse_key TEXT, position INTEGER, left TEXT, right TEXT, signature TEXT)");
const ins = t.prepare("INSERT INTO hafs_proof VALUES (?,?,?,?,?,?)");
t.exec("BEGIN");
for (const r of runs) for (const x of r.rows) ins.run(r.pair, x.vk, x.pos, x.a, x.b, x.sig);
t.exec("COMMIT"); t.close();

const full = process.argv.includes("--all");
for (const r of runs) {
  console.log(`\n══ ${r.pair}: ${r.words.toLocaleString("en")} words, ${r.same.toLocaleString("en")} identical, ${r.rows.length} differ`);
  const groups = new Map();
  for (const x of r.rows) { if (!groups.has(x.sig)) groups.set(x.sig, []); groups.get(x.sig).push(x); }
  for (const [sig, xs] of [...groups].sort((p, s) => s[1].length - p[1].length)) {
    console.log(`  ${String(xs.length).padStart(4)}×  ${sig}`);
    for (const x of xs.slice(0, full ? xs.length : 3)) console.log(`           ${x.vk}:${x.pos}  ${x.a}  |  ${x.b}`);
  }
}
if (unknown.size) console.log("\nunmapped characters:", [...unknown].map(([c, n]) => `${c.codePointAt(0).toString(16)}×${n}`).join(", "));
