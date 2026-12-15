// Cross-check the at-Taysir variant readings (Corpus Coranicum, via Nizamani's dataset) against the
// King Fahd Complex (KFGQPC) full texts of seven transmissions, independently of each other.
//
// For each KFGQPC text: align it word by word with our Hafs words (quran.db, read-only), sura by
// sura as one stream (the transmissions number their ayat differently), and label every word.
// Then compare, per transmission, the words where KFGQPC differs from Hafs with the words where
// at-Taysir says that transmission differs. KFGQPC's own Hafs text runs too, as the control.
// Results go to the test database (sources/qiraat-test.db), tables kfgqpc_word and crosscheck.
// Run qiraat-compare.mjs first: the word map from Corpus Coranicum numbering to ours comes from it.
//
//   node --no-warnings corpus-core/scripts/qiraat-crosscheck.mjs

import { DatabaseSync } from "node:sqlite";
import { readFileSync } from "node:fs";

const QURAN = "quran.db", TEST = "sources/qiraat-test.db";
const CC = "sources/corpus-coranicum-variants/data";
const KF = "sources/kfgqpc";
const TEXTS = [
  { id: "hafs", file: "hafs/data/hafsData_v18.json", taysir: "5 ʿĀṣim (Ḥafṣ)" },
  { id: "warsh", file: "warsh/data/warshData_v10.json", taysir: "1 Nāfiʿ (Warš)" },
  { id: "qaloon", file: "qaloon/data/QaloonData_v10.json", taysir: "1 Nāfiʿ (Qālūn)" },
  { id: "bazzi", file: "bazzi/data/BazziData_v07.json", taysir: "2 Ibn Kaṯīr (al-Bazzī)" },
  { id: "qumbul", file: "qumbul/data/QumbulData_v07.json", taysir: "2 Ibn Kaṯīr (Qunbul)" },
  { id: "doori", file: "doori/data/DooriData_v09.json", taysir: "3 Abū ʿAmr (ad-Dūrī)" },
  { id: "soosi", file: "soosi/data/SoosiData09.json", taysir: "3 Abū ʿAmr (as-Sūsī)" },
  { id: "shouba", file: "shouba/data/ShoubaData08.json", taysir: "5 ʿĀṣim (Šuʿba)" },
];

// ── normal forms ────────────────────────────────────────────────────────────
// base: decomposed; a hamza mark is ء; letter variants unified; small letters that are read
// (ۨ small noon, ۧ small yeh) become letters; the small waw/yeh of a lengthened pronoun dropped.
function base(s) {
  return (s ?? "").normalize("NFD")
    .replace(/اَ?َٔ?ٓ/g, "ءا")  // أٓ is ءا (KFGQPC ٱلۡأٓخِرَةِ, ours ٱلْءَاخِرَةِ)
    .replace(/[ٕٔ]/g, "ء")                // a hamza mark is ء, after its seat
    .replace(/ٱ/g, "ا")
    .replace(/[یىے]/g, "ي")
    .replace(/ک/g, "ك").replace(/ہ/g, "ه")
    .replace(/ۨ/g, "ن")                        // small noon is read (فَنُۨجِي)
    .replace(/ۥ/g, "و").replace(/[ۦۧ]/g, "ي") // small waw / yeh are read
    .replace(/ٰ/g, "ا")                        // dagger alif is a long ā
    .replace(/[ً-ࣰٍ-ࣲٖٗٞ]/g, "ً") // every tanwin form is one sign
    .replace(/[ـ‌‍\s]/g, "");
}
const LETTER = /[ء-غف-ي]/;
const letters = (s) => base(s).replace(/[^ء-غف-ي]/g, "").replace(/ا+/g, "ا");
// for telling a hamza-only difference: a dagger alif or madda standing for the hamza is dropped too
const hamzaKey = (s) => letters((s ?? "").normalize("NFD").replace(/[ٰٓ]/g, "")).replace(/ء/g, "").replace(/ا+/g, "ا");
const hasHamza = (s) => /[ءأ-ئٕٔ]/.test((s ?? "").normalize("NFC")) || /ٓ/.test(s ?? "");
const vowels = (s) => base(s).replace(/[^ء-غف-يً-ّ]/g, "");   // sukun dropped
const loose = (s) => letters(s).replace(/[ءا]/g, "");
const noHamza = (s) => s.replace(/ء/g, "");

// A word as letters, each with its marks (fatha, damma, kasra, shadda), and whether it ends in
// tanwin. The texts mark differently: the connecting alif carries a vowel in some and not in
// others, the letter after al- may lose its shadda and vowel, tanwin sits on the alif or before
// it. So a vowel only counts where BOTH texts mark that letter; a mark on one side only is not a
// difference. That also sets aside a vowel added on a silent last letter (Warsh's naql, the
// lengthened -hum), which is connected speech, not a different word.
// marks: f fatha, d damma, k kasra, s shadda, 0 sukun (written), e imala/taqlil sign
const MARK = { "َ": "f", "ُ": "d", "ِ": "k", "ّ": "s", "ْ": "0", "ۡ": "0", "ٜ": "e", "۪": "e", "ۭ": "e" };
// tanwin by case: KFGQPC's successive forms ٗ ٞ ٖ and the open forms are the same three
const TANWIN = { "ً": "an", "ࣰ": "an", "ٗ": "an", "ٌ": "un", "ࣱ": "un", "ٞ": "un", "ٍ": "in", "ࣲ": "in", "ٖ": "in" };
function units(s) {
  const pre = s.normalize("NFD")
    // tanwin before iqlab / ikhfa: a vowel (maybe with shadda) and a small mim
    .replace(/([َ-ِ])(ّ?)[ۭۢ](?=ا?[^ء-ي]*$)/, (_, v, sh) => ({ "َ": "ً", "ُ": "ٌ", "ِ": "ٍ" })[v] + sh)
    .replace(/([ً-ٍ])(ّ?)[ۭۢ]/g, "$1$2")          // a small mim after a tanwin is the same sign
    .replace(/ـ([ً-ْۡ]+)([ٕٔ])/g, "ـ$2$1"); // ـْٔ and ـٔۡ: the sukun is the hamza's
  const out = []; let tanwin = "";
  for (const ch of pre) {
    if (TANWIN[ch]) { tanwin = TANWIN[ch]; continue; }
    const c = base(ch);
    if (c && LETTER.test(c)) { for (const l of c) out.push({ c: l, m: "" }); }
    else if (MARK[ch] && out.length) out[out.length - 1].m += MARK[ch];
  }
  // a double alif (dagger alif beside a written one) is one letter, as in letters()
  const merged = []; for (const u of out) { const p = merged[merged.length - 1]; if (p && p.c === "ا" && u.c === "ا") p.m += u.m; else merged.push(u); }
  for (const u of merged) u.m = [...new Set(u.m)].sort().join("");
  return { out: merged, tanwin };
}
const vowelOf = (m) => m.replace(/[se]/g, "");
function label(ours, theirs) {
  const lo = letters(ours), lt = letters(theirs);
  if (lo !== lt) {
    // A hamza more or less is a real difference, not a sound: Nāfiʿ's نَبِيء writes the root's
    // third letter that Ḥafṣ's نَبِيّ hides. Labelled by direction, because one transmission
    // drops thousands by a general rule (Warsh's يُومِنُونَ) that at-Taysir states once.
    if ((hasHamza(ours) || hasHamza(theirs)) && hamzaKey(ours) === hamzaKey(theirs)) {
      const count = (s) => (letters(s).match(/ء/g) ?? []).length;
      return count(theirs) > count(ours) ? "hamza-added" : "hamza-dropped";
    }
    // a pronoun lengthened or not (-humū, -hī): one text adds a final و / ي after its م or ه
    const [sh, lg] = lo.length < lt.length ? [lo, lt] : [lt, lo];
    if (lg.length === sh.length + 1 && lg.startsWith(sh) && /[مه]$/.test(sh) && /[وي]$/.test(lg)) return "silah";
    if (lo.replace(/ا/g, "") === lt.replace(/ا/g, "")) return "alif";   // a long ā more or less: real or spelling
    return "letters";
  }
  const a = units(ours), b = units(theirs);
  if (a.tanwin !== b.tanwin) return "vowels";
  let result = "same";
  const last = a.out.length - 1;
  for (let k = 0; k <= last; k++) {
    const x = a.out[k].m, y = b.out[k].m;
    let vx = vowelOf(x), vy = vowelOf(y);
    const sx = k > 0 && x.includes("s"), sy = k > 0 && y.includes("s");    // a first letter's shadda is merging across words
    // the yāʾ of "my", open or closed: a vowel on a last ي in one text only
    if (k === last && a.out[k].c === "ي" && (!!vx.replace("0", "")) !== (!!vy.replace("0", ""))) return "vowels";
    if (vx && vy && (vx !== vy || sx !== sy)) {
      // our last letter silent, theirs voweled: connected speech (naql, a lengthened -hum) or a real variant
      if (k === last && vx === "0") { result = "connected"; continue; }
      return "vowels";
    }
    if ((x.includes("e") !== y.includes("e")) && result === "same") result = "imala";
  }
  return result;
}

// ── our words, as one stream per sura ───────────────────────────────────────
const q = new DatabaseSync(QURAN, { readOnly: true });
const ours = new Map(); // sura → [{key, pos, arabic}]
for (const s of q.prepare(`SELECT ws.verse_key, ws.word_position, ws.form_arabic, v.chapter_id, v.verse_number
    FROM word_segments ws JOIN verses v ON v.verse_key = ws.verse_key
    ORDER BY v.chapter_id, v.verse_number, ws.word_position, ws.segment_number`).iterate()) {
  if (!ours.has(s.chapter_id)) ours.set(s.chapter_id, []);
  const ws = ours.get(s.chapter_id);
  const last = ws[ws.length - 1];
  if (last && last.key === s.verse_key && last.pos === s.word_position) last.arabic += s.form_arabic ?? "";
  else ws.push({ key: s.verse_key, pos: s.word_position, arabic: s.form_arabic ?? "" });
}
q.close();

// ── align two streams (greedy, resyncing on a run of two equal words) ───────
function alignStreams(a, b) {
  const ka = a.map((w) => loose(w.arabic)), kb = b.map((w) => loose(w.arabic));
  const pairs = [], blocks = [];
  let i = 0, j = 0;
  const anchor = (x, y) => x < a.length && y < b.length && ka[x] === kb[y] &&
    (x + 1 >= a.length || y + 1 >= b.length || ka[x + 1] === kb[y + 1]);
  while (i < a.length && j < b.length) {
    if (ka[i] === kb[j]) { pairs.push([a[i], b[j]]); i++; j++; continue; }
    let found = null;
    for (let d = 1; d <= 16 && !found; d++) {
      const opts = [];
      for (let di = 0; di <= d; di++) opts.push([di, d - di]);
      opts.sort((p, r) => Math.abs(p[0] - p[1]) - Math.abs(r[0] - r[1]));
      for (const [di, dj] of opts) if (anchor(i + di, j + dj)) { found = [di, dj]; break; }
    }
    const [di, dj] = found ?? [1, 1];
    if (di === dj) for (let k = 0; k < di; k++) pairs.push([a[i + k], b[j + k]]);
    else blocks.push({ ours: a.slice(i, i + di), theirs: b.slice(j, j + dj) });
    i += di; j += dj;
  }
  if (i < a.length || j < b.length) blocks.push({ ours: a.slice(i), theirs: b.slice(j) });
  return { pairs, blocks };
}

// ── at-Taysir: the words each transmission reads otherwise, in our numbering ─
const t = new DatabaseSync(TEST);
const ccToOurs = new Map(); // "key|ccpos" → our pos
for (const r of t.prepare("SELECT verse_key, our_positions, cc_positions FROM alignment WHERE our_positions IS NOT NULL AND cc_positions IS NOT NULL").iterate()) {
  const op = +String(r.our_positions).split("+")[0];
  for (const cp of String(r.cc_positions).split("+")) ccToOurs.set(`${r.verse_key}|${cp}`, op);
}
// From the CSV: a reader's column is filled where both transmitters agree and differ from the
// reference, a transmitter's column where the two disagree. A word the CSV lost is taken from the
// full JSON, by the transmitter's own row or else the reader's row.
// Read from the full JSON, not the CSV. The CSV lost two words (2:185 word 35, 12:110 word 11), and
// in 79 words its reader column holds one transmitter's reading only (see below), so "reader column
// = both transmitters" is not safe. The CSV is used for one thing: the reference transliteration.
//
// In the JSON a transmitter's reading comes as two rows: one under the reader's name, then the same
// words under "reader (transmitter)". The first is a copy, not a statement about both transmitters.
// So: a transmitter reads its own row where it has one for the word, otherwise the reader's row.
const ref = new Map(); // "key|ccpos" → the reference (Ḥafṣ, Cairo 1924) in transliteration
for (const l of readFileSync(`${CC}/taisir_variants.csv`, "utf8").replace(/^﻿/, "").split(/\r?\n/).slice(1)) {
  if (!l) continue; const f = l.split(","); ref.set(`${+f[0]}:${+f[1]}|${+f[2]}`, f[3]);
}
ref.set("2:185|35", "l-ʿusra"); ref.set("12:110|11", "fa-nuǧǧiya");   // the two words the CSV lost
const TRANSMITTERS = ["1 Nāfiʿ (Qālūn)", "1 Nāfiʿ (Warš)", "2 Ibn Kaṯīr (al-Bazzī)", "2 Ibn Kaṯīr (Qunbul)",
  "3 Abū ʿAmr (ad-Dūrī)", "3 Abū ʿAmr (as-Sūsī)", "4 Ibn ʿĀmir (Hišām)", "4 Ibn ʿĀmir (Ibn Ḏakwān)", "5 ʿĀṣim (Šuʿba)",
  "5 ʿĀṣim (Ḥafṣ)", "6 Ḥamza (Ḫallād)", "6 Ḥamza (Ḫalaf)", "7 al-Kisāʾī (ad-Dūrī)", "7 al-Kisāʾī (al-Laiṯ)"];
const taysirDiff = new Map(TRANSMITTERS.map((t) => [t, new Map()])); // transmitter → Map("key|ourpos" → variant translit)
const all = JSON.parse(readFileSync(`${CC}/all_variants_fixed.json`, "utf8"));
const norm = (x) => (x ?? "").trim().toLowerCase();
for (const e of all) {
  const key = `${e.surah}:${e.verse}`;
  const rows = e.variants.filter((r) => r.work.includes("Taisīr"));
  const byName = new Map(); // row name → { word → text }
  for (let i = 0; i < rows.length; i++) {
    const r = rows[i], next = rows[i + 1];
    if (!r.reader.includes("(") && next && next.reader.startsWith(r.reader + " (")) continue;   // the copy
    if (!byName.has(r.reader)) byName.set(r.reader, {});
    Object.assign(byName.get(r.reader), r.words);
  }
  for (const t of TRANSMITTERS) {
    const own = byName.get(t) ?? {}, shared = byName.get(t.replace(/ \(.*\)$/, "")) ?? {};
    for (const p of new Set([...Object.keys(own), ...Object.keys(shared)])) {
      const txt = own[p] ?? shared[p], r0 = ref.get(`${key}|${+p}`);
      if (r0 === undefined || norm(txt) === norm(r0)) continue;
      taysirDiff.get(t).set(`${key}|${ccToOurs.get(`${key}|${+p}`) ?? +p}`, txt);
    }
  }
}

// ── run every text ──────────────────────────────────────────────────────────
t.exec(`DROP TABLE IF EXISTS kfgqpc_word; DROP TABLE IF EXISTS kfgqpc_block; DROP TABLE IF EXISTS crosscheck;
  CREATE TABLE kfgqpc_word (riwaya TEXT, verse_key TEXT, our_position INTEGER, ours TEXT, theirs TEXT,
    label TEXT, taysir TEXT);
  CREATE TABLE kfgqpc_block (riwaya TEXT, verse_key TEXT, our_positions TEXT, ours TEXT, theirs TEXT);
  CREATE TABLE crosscheck (riwaya TEXT, verse_key TEXT, our_position INTEGER, verdict TEXT, label TEXT,
    ours TEXT, theirs TEXT, taysir TEXT);`);
const insW = t.prepare("INSERT INTO kfgqpc_word VALUES (?,?,?,?,?,?,?)");
const insB = t.prepare("INSERT INTO kfgqpc_block VALUES (?,?,?,?,?)");
const insC = t.prepare("INSERT INTO crosscheck VALUES (?,?,?,?,?,?,?,?)");
const report = [];
t.exec("BEGIN");
for (const T of TEXTS) {
  const rows = JSON.parse(readFileSync(`${KF}/${T.file}`, "utf8").replace(/^﻿/, ""));
  const theirs = new Map();
  for (const r of rows) {
    const sura = +(r.sura_no ?? r.sora);
    if (!theirs.has(sura)) theirs.set(sura, []);
    for (const tok of String(r.aya_text).split(/\s+/)) if (LETTER.test(base(tok))) theirs.get(sura).push({ arabic: tok });
  }
  const tdiff = taysirDiff.get(T.taysir);
  const counts = { words: 0, labels: {}, blockWords: 0, blocks: 0 };
  const cross = { both: 0, taysirOnly: 0, kfOnly: 0, kfOnlyByLabel: {}, taysirOnlyByLabel: {} };
  const seen = new Set();
  for (const [sura, a] of ours) {
    const { pairs, blocks } = alignStreams(a, theirs.get(sura) ?? []);
    for (const [o, th] of pairs) {
      const lab = label(o.arabic, th.arabic), k = `${o.key}|${o.pos}`, tv = tdiff.get(k) ?? null;
      seen.add(k);
      counts.words++; counts.labels[lab] = (counts.labels[lab] ?? 0) + 1;
      if (lab !== "same") insW.run(T.id, o.key, o.pos, o.arabic, th.arabic, lab, tv);
      const kfDiff = ["vowels", "letters", "alif", "hamza-added", "hamza-dropped"].includes(lab);
      if (kfDiff && tv) { cross.both++; insC.run(T.id, o.key, o.pos, "both", lab, o.arabic, th.arabic, tv); }
      else if (kfDiff) { cross.kfOnly++; cross.kfOnlyByLabel[lab] = (cross.kfOnlyByLabel[lab] ?? 0) + 1; insC.run(T.id, o.key, o.pos, "kfgqpc-only", lab, o.arabic, th.arabic, null); }
      else if (tv) { cross.taysirOnly++; cross.taysirOnlyByLabel[lab] = (cross.taysirOnlyByLabel[lab] ?? 0) + 1; insC.run(T.id, o.key, o.pos, "taysir-only", lab, o.arabic, th.arabic, tv); }
    }
    for (const b of blocks) {
      counts.blocks++; counts.blockWords += b.ours.length;
      insB.run(T.id, b.ours[0]?.key ?? null, b.ours.map((w) => w.pos).join("+"), b.ours.map((w) => w.arabic).join(" "), b.theirs.map((w) => w.arabic).join(" "));
      for (const o of b.ours) { const k = `${o.key}|${o.pos}`; seen.add(k); if (tdiff.has(k)) { cross.taysirOnly++; cross.taysirOnlyByLabel.block = (cross.taysirOnlyByLabel.block ?? 0) + 1; insC.run(T.id, o.key, o.pos, "taysir-only", "block", o.arabic, b.theirs.map((w) => w.arabic).join(" "), tdiff.get(k)); } }
    }
  }
  report.push({ id: T.id, taysirWords: tdiff.size, ...counts, ...cross });
}
t.exec("COMMIT");

// ── report ──────────────────────────────────────────────────────────────────
const n = (x) => (x ?? 0).toLocaleString("en");
for (const r of report) {
  console.log(`\n${r.id}: ${n(r.words)} words paired, ${n(r.blockWords)} of ours in ${r.blocks} unpaired blocks`);
  console.log(`  labels: ${Object.entries(r.labels).sort((x, y) => y[1] - x[1]).map(([k, v]) => `${k} ${n(v)}`).join(", ")}`);
  console.log(`  at-Taysir words for it: ${n(r.taysirWords)}`);
  console.log(`  agree (both differ): ${n(r.both)} | KFGQPC only: ${n(r.kfOnly)} (${Object.entries(r.kfOnlyByLabel).map(([k, v]) => `${k} ${v}`).join(", ")}) | at-Taysir only: ${n(r.taysirOnly)} (${Object.entries(r.taysirOnlyByLabel).map(([k, v]) => `${k} ${v}`).join(", ")})`);
}
console.log(`\nwritten: ${TEST} (kfgqpc_word, kfgqpc_block, crosscheck)`);
