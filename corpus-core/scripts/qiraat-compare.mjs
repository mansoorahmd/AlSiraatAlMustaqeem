// Compare the Corpus Coranicum variant-readings dataset (Nizamani, at-Taysir, seven readers and
// fourteen transmitters) with quran.db word by word, and write the result to a separate test
// database. quran.db is opened read-only and never written.
//
//   node --no-warnings corpus-core/scripts/qiraat-compare.mjs \
//     [quran.db] [sources/corpus-coranicum-variants/data/taisir_variants.csv] [sources/qiraat-test.db]
//
// Word numbering: ours is word_segments.word_position (the morphology's words; the `words` table
// also carries an end-of-ayah row per ayah). Theirs is the CSV's `word`, over the Cairo 1924 text.
// Words are compared by their letter skeleton: vowels, Quranic marks and the encoding differences
// between the two texts (ی / ي / ى, ٱ / ا, a hamza on its seat) are set aside.

import { DatabaseSync } from "node:sqlite";
import { readFileSync, rmSync, existsSync } from "node:fs";

const [quranPath = "quran.db",
  csvPath = "sources/corpus-coranicum-variants/data/taisir_variants.csv",
  outPath = "sources/qiraat-test.db"] = process.argv.slice(2);

// ── the letter skeleton ─────────────────────────────────────────────────────
export function skeleton(s) {
  return (s ?? "")
    .normalize("NFD")
    .replace(/[ٕٔ]/g, "ء")   // a hamza mark is a hamza, whatever carries it (أ ؤ ئ ـٔ)
    .replace(/[̀-ًͯ-ٰٟۖ-ۭ࣓-ࣿـ‌‍\s]/g, "")
    .replace(/ٱ/g, "ا")           // ٱ → ا
    .replace(/[یى]/g, "ي")   // ی ى → ي
    .replace(/ک/g, "ك")           // ک → ك
    .replace(/ہ/g, "ه");          // ہ → ه
}

// ── CSV (quoted fields allowed) ─────────────────────────────────────────────
function parseCsv(text) {
  const rows = []; let row = [], field = "", quoted = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (quoted) {
      if (c === '"') { if (text[i + 1] === '"') { field += '"'; i++; } else quoted = false; }
      else field += c;
    } else if (c === '"') quoted = true;
    else if (c === ",") { row.push(field); field = ""; }
    else if (c === "\n" || c === "\r") {
      if (c === "\r" && text[i + 1] === "\n") i++;
      row.push(field); field = ""; if (row.length > 1 || row[0] !== "") rows.push(row); row = [];
    } else field += c;
  }
  if (field !== "" || row.length) { row.push(field); rows.push(row); }
  return rows;
}

// ── load theirs ─────────────────────────────────────────────────────────────
const [header, ...body] = parseCsv(readFileSync(csvPath, "utf8").replace(/^﻿/, ""));
const readingCols = header.slice(5);
const theirs = new Map(); // verse_key → [{pos, translit, arabic, readings:{col:text}}]
for (const r of body) {
  const key = `${+r[0]}:${+r[1]}`;
  const readings = {};
  readingCols.forEach((col, k) => { if (r[5 + k]) readings[col] = r[5 + k]; });
  if (!theirs.has(key)) theirs.set(key, []);
  theirs.get(key).push({ pos: +r[2], translit: r[3], arabic: r[4], readings });
}

// ── load ours ───────────────────────────────────────────────────────────────
const q = new DatabaseSync(quranPath, { readOnly: true });
const ours = new Map(); // verse_key → [{pos, arabic, lemma, root}]
for (const s of q.prepare(`SELECT verse_key, word_position, segment_type, form_arabic, lemma_arabic,
    root_arabic FROM word_segments ORDER BY verse_key, word_position, segment_number`).iterate()) {
  if (!ours.has(s.verse_key)) ours.set(s.verse_key, []);
  const ws = ours.get(s.verse_key);
  let w = ws[ws.length - 1];
  if (!w || w.pos !== s.word_position) { w = { pos: s.word_position, arabic: "", lemma: null, root: null }; ws.push(w); }
  w.arabic += s.form_arabic ?? "";
  if (s.segment_type === "STEM" && !w.lemma) { w.lemma = s.lemma_arabic; w.root = s.root_arabic; }
}
const verseOrder = q.prepare("SELECT verse_key FROM verses ORDER BY id").all().map((v) => v.verse_key);
q.close();

// ── align each ayah ─────────────────────────────────────────────────────────
// same: one word each, same skeleton. split: one of ours is two of theirs. merge: two of ours are
// one of theirs. differ: one word each, other letters. only-cc / only-ours: left over.
const align = [];
const stats = { verses: 0, sameCount: 0, countDiff: [], kinds: {} };
for (const key of verseOrder) {
  const a = ours.get(key) ?? [], b = theirs.get(key) ?? [];
  stats.verses++;
  if (a.length === b.length) stats.sameCount++; else stats.countDiff.push({ key, ours: a.length, cc: b.length });
  let i = 0, j = 0;
  const push = (kind, ow, cw) => {
    stats.kinds[kind] = (stats.kinds[kind] ?? 0) + 1;
    align.push({ key, kind, our: ow, cc: cw });
  };
  while (i < a.length || j < b.length) {
    const A = a[i], B = b[j];
    if (!A) { push("only-cc", null, [B]); j++; continue; }
    if (!B) { push("only-ours", [A], null); i++; continue; }
    const sa = skeleton(A.arabic), sb = skeleton(B.arabic);
    if (sa === sb) { push("same", [A], [B]); i++; j++; continue; }
    if (b[j + 1] && sa === sb + skeleton(b[j + 1].arabic)) { push("split", [A], [B, b[j + 1]]); i++; j += 2; continue; }
    if (a[i + 1] && sa + skeleton(a[i + 1].arabic) === sb) { push("merge", [A, a[i + 1]], [B]); i += 2; j++; continue; }
    if (b[j + 1] && sa === skeleton(b[j + 1].arabic) && skeleton(a[i + 1]?.arabic) !== sb) { push("only-cc", null, [B]); j++; continue; }
    if (a[i + 1] && skeleton(a[i + 1].arabic) === sb && skeleton(b[j + 1]?.arabic) !== sa) { push("only-ours", [A], null); i++; continue; }
    push("differ", [A], [B]); i++; j++;
  }
}

// ── write the test database ─────────────────────────────────────────────────
if (existsSync(outPath)) rmSync(outPath);
const out = new DatabaseSync(outPath);
out.exec(`
  CREATE TABLE meta (key TEXT PRIMARY KEY, value TEXT);
  CREATE TABLE alignment (
    verse_key TEXT, kind TEXT,
    our_positions TEXT, our_arabic TEXT, our_lemma TEXT, our_root TEXT,
    cc_positions TEXT, cc_arabic TEXT, cc_translit TEXT);
  CREATE TABLE variant (
    verse_key TEXT, cc_position INTEGER, our_position INTEGER, alignment TEXT,
    reading TEXT, level TEXT, hafs_translit TEXT, variant_translit TEXT,
    our_arabic TEXT, our_lemma TEXT, our_root TEXT);
  CREATE INDEX variant_key ON variant (verse_key, our_position);
`);
const insA = out.prepare("INSERT INTO alignment VALUES (?,?,?,?,?,?,?,?,?)");
const insV = out.prepare("INSERT INTO variant VALUES (?,?,?,?,?,?,?,?,?,?,?)");
out.exec("BEGIN");
let variantCells = 0;
const variantWords = { total: 0, byKind: {} };
for (const r of align) {
  const o = r.our ?? [], c = r.cc ?? [];
  insA.run(r.key, r.kind,
    o.map((w) => w.pos).join("+") || null, o.map((w) => w.arabic).join(" ") || null,
    o[0]?.lemma ?? null, o[0]?.root ?? null,
    c.map((w) => w.pos).join("+") || null, c.map((w) => w.arabic).join(" ") || null,
    c.map((w) => w.translit).join(" ") || null);
  for (const cw of c) {
    const cols = Object.keys(cw.readings);
    if (!cols.length) continue;
    variantWords.total++;
    variantWords.byKind[r.kind] = (variantWords.byKind[r.kind] ?? 0) + 1;
    for (const col of cols) {
      variantCells++;
      insV.run(r.key, cw.pos, o.length === 1 ? o[0].pos : null, r.kind,
        col, col.includes("(") ? "transmitter" : "reader", cw.translit, cw.readings[col],
        o.map((w) => w.arabic).join(" ") || null, o[0]?.lemma ?? null, o[0]?.root ?? null);
    }
  }
}
const meta = out.prepare("INSERT INTO meta VALUES (?,?)");
meta.run("source", "github.com/arnizamani/corpus_coranicum_variants_dataset (data: CC BY-SA 4.0)");
meta.run("built", new Date().toISOString());
meta.run("stats", JSON.stringify({ ...stats, variantWords, variantCells }));
out.exec("COMMIT");
out.close();

// ── report ──────────────────────────────────────────────────────────────────
const n = (x) => x.toLocaleString("en");
const oursWords = [...ours.values()].reduce((s, w) => s + w.length, 0);
const ccWords = [...theirs.values()].reduce((s, w) => s + w.length, 0);
console.log(`words: ours ${n(oursWords)}, Corpus Coranicum ${n(ccWords)}`);
console.log(`ayat: ${n(stats.verses)}; same word count in ${n(stats.sameCount)}; different in ${stats.countDiff.length}`);
for (const d of stats.countDiff) console.log(`  ${d.key}: ours ${d.ours}, cc ${d.cc}`);
console.log("alignment:", Object.entries(stats.kinds).map(([k, v]) => `${k} ${n(v)}`).join(", "));
console.log(`words with a variant: ${n(variantWords.total)} (${Object.entries(variantWords.byKind).map(([k, v]) => `${k} ${v}`).join(", ")}); variant cells ${n(variantCells)}`);
const show = (kind, max) => {
  const rows = align.filter((r) => r.kind === kind);
  if (!rows.length) return;
  console.log(`\n${kind} (${rows.length}${rows.length > max ? `, first ${max}` : ""}):`);
  for (const r of rows.slice(0, max)) {
    console.log(`  ${r.key}  ours ${(r.our ?? []).map((w) => `${w.pos} ${w.arabic}`).join(" + ") || "-"}  |  cc ${(r.cc ?? []).map((w) => `${w.pos} ${w.arabic}`).join(" + ") || "-"}`);
  }
};
for (const k of ["split", "merge", "only-ours", "only-cc"]) show(k, 30);
show("differ", 60);
console.log(`\nwritten: ${outPath}`);
