// Shared helpers for the variant-readings (qirāʾāt) test scripts: our words, the King Fahd Complex
// (KFGQPC) texts, the at-Taysīr rows, and a strict notation that every Arabic encoding maps into.
// quran.db is always opened read-only.

import { DatabaseSync } from "node:sqlite";
import { readFileSync } from "node:fs";

export const QURAN = process.env.QF_QURAN_DB ?? "quran.db", TEST = "sources/qiraat-test.db";   // QF_QURAN_DB as the other corpus scripts
export const CC = "sources/corpus-coranicum-variants/data";
export const KF = "sources/kfgqpc";

// The seven KFGQPC texts besides Ḥafṣ, each with the at-Taysīr transmitter it is, and the family
// of its encoding (the Maghribi-style files have no ٱ and use ْ as sukun).
export const TEXTS = [
  { id: "hafs", file: "hafs/data/hafsData_v18.json", taysir: "5 ʿĀṣim (Ḥafṣ)", enc: "kfgqpc" },
  { id: "warsh", file: "warsh/data/warshData_v10.json", taysir: "1 Nāfiʿ (Warš)", enc: "maghribi" },
  { id: "qaloon", file: "qaloon/data/QaloonData_v10.json", taysir: "1 Nāfiʿ (Qālūn)", enc: "maghribi" },
  { id: "bazzi", file: "bazzi/data/BazziData_v07.json", taysir: "2 Ibn Kaṯīr (al-Bazzī)", enc: "kfgqpc" },
  { id: "qumbul", file: "qumbul/data/QumbulData_v07.json", taysir: "2 Ibn Kaṯīr (Qunbul)", enc: "kfgqpc" },
  { id: "doori", file: "doori/data/DooriData_v09.json", taysir: "3 Abū ʿAmr (ad-Dūrī)", enc: "doori" },
  { id: "soosi", file: "soosi/data/SoosiData09.json", taysir: "3 Abū ʿAmr (as-Sūsī)", enc: "doori" },
  { id: "shouba", file: "shouba/data/ShoubaData08.json", taysir: "5 ʿĀṣim (Šuʿba)", enc: "kfgqpc" },
];

export const TRANSMITTERS = ["1 Nāfiʿ (Qālūn)", "1 Nāfiʿ (Warš)", "2 Ibn Kaṯīr (al-Bazzī)", "2 Ibn Kaṯīr (Qunbul)",
  "3 Abū ʿAmr (ad-Dūrī)", "3 Abū ʿAmr (as-Sūsī)", "4 Ibn ʿĀmir (Hišām)", "4 Ibn ʿĀmir (Ibn Ḏakwān)", "5 ʿĀṣim (Šuʿba)",
  "5 ʿĀṣim (Ḥafṣ)", "6 Ḥamza (Ḫallād)", "6 Ḥamza (Ḫalaf)", "7 al-Kisāʾī (ad-Dūrī)", "7 al-Kisāʾī (al-Laiṯ)"];
export const readerOf = (t) => t.replace(/ \(.*\)$/, "");

// ── lenient keys, used only to pair two word streams ────────────────────────
export function base(s) {
  return (s ?? "").normalize("NFD")
    .replace(/اَ?َٔ?ٓ/g, "ءا")
    .replace(/[ٕٔ]/g, "ء")
    .replace(/ٱ/g, "ا")
    .replace(/[یىےٮ]/g, "ي")
    .replace(/ک/g, "ك").replace(/[ہھ]/g, "ه")
    .replace(/ۨ/g, "ن")
    .replace(/ۥ/g, "و").replace(/[ۦۧ]/g, "ي")
    .replace(/ٰ/g, "ا")
    .replace(/[ـ‌‍‏\s]/g, "");
}
export const LETTER = /[ء-غف-ي]/;
export const letters = (s) => base(s).replace(/[^ء-غف-ي]/g, "").replace(/ا+/g, "ا");
export const loose = (s) => letters(s).replace(/[ءا]/g, "");

// align two word streams (greedy, resyncing on a run of two equal words), as qiraat-crosscheck.mjs
export function alignStreams(a, b) {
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

// ── our words ───────────────────────────────────────────────────────────────
// words: Map verse_key → [{key, pos, arabic, segs:[{type, form, lemma, lemmaBw, root, rootBw, pos}], lemma, root, ...}]
// streams: Map sura → the same word objects in reading order.
export function loadOurs(path = QURAN) {
  const q = new DatabaseSync(path, { readOnly: true });
  const words = new Map(), streams = new Map();
  for (const s of q.prepare(`SELECT ws.verse_key, ws.word_position, ws.segment_type, ws.form_arabic, ws.lemma_arabic,
      ws.lemma_buckwalter, ws.root_arabic, ws.root_buckwalter, ws.pos, v.chapter_id
      FROM word_segments ws JOIN verses v ON v.verse_key = ws.verse_key
      ORDER BY v.chapter_id, v.verse_number, ws.word_position, ws.segment_number`).iterate()) {
    if (!words.has(s.verse_key)) words.set(s.verse_key, []);
    if (!streams.has(s.chapter_id)) streams.set(s.chapter_id, []);
    const ws = words.get(s.verse_key);
    let w = ws[ws.length - 1];
    if (!w || w.pos !== s.word_position) {
      w = { key: s.verse_key, pos: s.word_position, arabic: "", segs: [], lemma: null, lemmaBw: null, root: null, rootBw: null, inl: false };
      ws.push(w); streams.get(s.chapter_id).push(w);
    }
    w.arabic += s.form_arabic ?? "";
    w.segs.push({ type: s.segment_type, form: s.form_arabic ?? "", lemma: s.lemma_arabic, lemmaBw: s.lemma_buckwalter, root: s.root_arabic, rootBw: s.root_buckwalter, pos: s.pos });
    if (s.segment_type === "STEM" && !w.lemma) { w.lemma = s.lemma_arabic; w.lemmaBw = s.lemma_buckwalter; w.root = s.root_arabic; w.rootBw = s.root_buckwalter; }
    if (s.pos === "INL") w.inl = true;
  }
  q.close();
  return { words, streams };
}

// a KFGQPC text as one word stream per sura, each word with the āyah it was printed in
export function loadKfgqpc(T) {
  const rows = JSON.parse(readFileSync(`${KF}/${T.file}`, "utf8").replace(/^﻿/, ""));
  const streams = new Map();
  for (const r of rows) {
    const sura = +(r.sura_no ?? r.sora);
    if (!streams.has(sura)) streams.set(sura, []);
    for (const tok of String(r.aya_text).split(/\s+/)) if (LETTER.test(base(tok))) streams.get(sura).push({ arabic: tok, aya: +r.aya_no });
  }
  return streams;
}

// ── quran.com's qirāʾāt data (Quran Foundation API), a third witness ─────────
// Read from the raw files the kit archived (quran-db-kit/data/qiraat/matrix/by_chapter/<n>.json);
// the kit's Python is not needed. A juncture is one place where it lists readings that differ; each
// reading is attributed to readers and to single transmitters. A transmitter reads the reading
// attributed to him, else the one attributed to his reader (the kit's rule, qiraat_sync.py).
// Its Arabic is typed by hand: often a phrase with a word of context or an ellipsis, in plain
// spelling, with marks left off. It is only ever compared loosely (see the build script).
export const QF = "quran-db-kit/data/qiraat";
// its transmitter id → [its reader id, its name without marks, the index of ours in TRANSMITTERS]
const QF_TRANSMITTERS = {
  3: [7, "qalun", 0], 4: [7, "warsh", 1], 5: [8, "al-bazzi", 2], 6: [8, "qunbul", 3], 7: [9, "ad-duri", 4], 8: [9, "as-susi", 5],
  9: [1, "hisham", 6], 10: [1, "ibn dhakwan", 7], 2: [5, "shubah", 8], 1: [5, "hafs", 9], 12: [2, "khallad", 10], 11: [2, "khalaf", 11],
  13: [4, "ad-duri", 12], 14: [4, "abu al-harith", 13],
};
const plainName = (s) => String(s).normalize("NFD").replace(/[^A-Za-z -]/g, "").toLowerCase();
/** A reading's text as words: split on spaces, ellipses, dots, dashes and slashes; only tokens with a letter. */
export const qfTokens = (text) => String(text ?? "").replace(/ /g, " ").split(/[\s…./\\-]+/).filter((t) => LETTER.test(base(t)));
export function loadQuranCom(dir = QF) {
  const manifest = JSON.parse(readFileSync(`${dir}/manifest.json`, "utf8"));
  const junctures = [];
  let checked = false;
  for (let c = 1; c <= 114; c++) {
    const doc = JSON.parse(readFileSync(`${dir}/matrix/by_chapter/${c}.json`, "utf8"));
    if (!checked) {
      // the ids are theirs: the fourteen must be who the table above says, or nothing is compared
      const seen = new Map(doc.transmitters.map((t) => [t.id, t]));
      for (const [id, [reader, name]] of Object.entries(QF_TRANSMITTERS)) {
        const t = seen.get(+id);
        if (!t || t.reader_id !== reader || plainName(t.name) !== name) throw new Error(`quran.com transmitter ${id} is not ${name} of reader ${reader}: ${JSON.stringify(t ?? null)}`);
      }
      checked = true;
    }
    for (const j of doc.junctures) {
      const positions = [];
      if (j.word_position != null) for (let p = j.start_word_position ?? j.word_position; p <= (j.end_word_position ?? j.word_position); p++) positions.push(p);
      const readings = j.readings.map((r) => ({ id: r.id, text: r.text_uthmani ?? r.text ?? "", tokens: qfTokens(r.text_uthmani ?? r.text), cells: r.matrix?.cells ?? [] }));
      const byT = new Map(), others = new Map();   // ours (the fourteen) / theirs beyond the seven → reading id (null: none, or more than one)
      const readingOf = (tid, reader) => {
        const own = readings.filter((r) => r.cells.some((x) => x.type === "transmitter" && x.transmitter_id === tid));
        const got = own.length ? own : readings.filter((r) => r.cells.some((x) => x.type === "reader" && x.reader_id === reader));
        return got.length === 1 ? got[0].id : null;
      };
      for (const t of doc.transmitters) {
        const mine = QF_TRANSMITTERS[t.id];
        if (mine) byT.set(TRANSMITTERS[mine[2]], readingOf(t.id, t.reader_id)); else others.set(t.name, readingOf(t.id, t.reader_id));
      }
      junctures.push({ id: j.id, key: j.verse_key, category: j.category ?? null, positions, text: j.text ?? null, readings: readings.map(({ cells, ...r }) => r), byT, others });
    }
  }
  return { junctures, downloaded: manifest.downloaded_at ?? null, source: manifest.source ?? null };
}

// ── the strict notation ─────────────────────────────────────────────────────
// Every text is mapped to one notation: a word is a list of units {c, m}, one per letter that is
// written or read (a hamza is always its own unit ء after its seat; a dagger alif, small waw, small
// yeh and small noon become the letters ا و ي ن), each with a set of marks:
//   a u i            short vowels           an un in    tanwin (every form)
//   shadda           doubling               imala       imāla / taqlīl sign
//   ishmam           a dot on a consonant (ishmām, ikhtilās)
// Read but not compared (they are notation or length, not a different word): sukun, silent marks,
// madda, sakta, the small mim of iqlab, the marks on an alif that carries no hamza (the Maghribi
// texts put the joining vowel and a dot on hamzat al-waṣl; a tashīl dot there leaves the hamza
// unit missing, which is what counts).
// Every character is looked up; one that is in no table is counted in `unmapped` and reported.

const IGNORE = /[\s٠-٩۰-۹ۖ-ۛ۞۩‌-‏﻿]/gu;   // spaces, digits, pause marks, rubʿ, sajda, ZW chars
const MARK = {
  "َ": "a", "ُ": "u", "ِ": "i",
  "ً": "an", "ࣰ": "an", "ٗ": "an",
  "ٌ": "un", "ࣱ": "un", "ٞ": "un",
  "ٍ": "in", "ࣲ": "in", "ٖ": "in",
  "ّ": "shadda",
  "ْ": "sukun", "ۡ": "sukun", "۟": "silent", "۠": "silent",
  "ٓ": "madda", "ۤ": "madda",
  "ٔ": "hamza", "ٕ": "hamza",
  "ٰ": "dagger", "ۥ": "small-waw", "ࣳ": "small-waw", "ۦ": "small-yeh", "ۧ": "small-yeh", "ۨ": "small-noon",
  "ۢ": "mim", "ۭ": "low-mim",
  "۪": "low-dot", "ٜ": "low-dot",
  "۬": "high-dot", "۫": "high-dot",
  "ۜ": "sakta", "ۣ": "sakta",
};
const LETTER_MAP = { "ی": "ي", "ى": "ي", "ے": "ي", "ٮ": "ي", "ک": "ك", "ہ": "ه", "ھ": "ه", "ة": "ت" };
const isLetterCh = (ch) => /[ء-غف-يٱ]/.test(ch);
export const unmapped = new Map();   // char → count

// ْ is the sukun in our text and the Maghribi files, but the silent-letter sign in the Complex's
// Ḥafṣ-style files (hafs, shouba, bazzi, qumbul, doori, soosi), whose sukun is ۡ.
const SUKUN_IS_SILENT = new Set(["kfgqpc", "doori"]);
export function units(text, enc = "kfgqpc") {
  const s = (text ?? "").normalize("NFD").replace(IGNORE, "");
  const raw = [];
  for (const ch0 of s) {
    const ch = LETTER_MAP[ch0] ?? ch0;
    if (ch === "ـ") { raw.push({ c: "_", m: [] }); continue; }
    if (isLetterCh(ch)) { raw.push(ch === "ٱ" ? { c: "ا", m: [], wasl: true } : { c: ch, m: [] }); continue; }
    if (ch === "ۜ" && raw[raw.length - 1]?.c === "ص") { raw[raw.length - 1].c = "س"; continue; }   // صۜ is read سين
    const t = ch === "ْ" && SUKUN_IS_SILENT.has(enc) ? "silent" : MARK[ch];
    if (!t) { unmapped.set(ch0, (unmapped.get(ch0) ?? 0) + 1); continue; }
    if (!raw.length) raw.push({ c: "^", m: [] });
    raw[raw.length - 1].m.push(t);
  }
  // a letter that is written but never read (marked silent; an alif with a sukun) is left out,
  // except at the start of a word, where the Maghribi files mark hamzat al-waṣl with ۟
  for (let k = raw.length - 1; k >= 1; k--) {
    const u = raw[k];
    if (u.c === "_" || u.m.includes("hamza")) continue;
    const prevV = raw[k - 1].m;
    const maghribiSilent = enc === "maghribi" && u.m.join() === "sukun" &&
      ((u.c === "و" && prevV.includes("u")) || (u.c === "ي" && prevV.includes("i")));
    if (u.m.includes("silent") || maghribiSilent || (u.c === "ا" && u.m.includes("sukun"))) {
      if (u.m.some((x) => x !== "silent" && x !== "sukun" && x !== "madda")) continue;
      raw.splice(k, 1);
    }
  }
  // Warsh and Qālūn write a final ئِ as ءِ and a yāʾ with sukun (تِلْقَآءِےْ)
  if (enc === "maghribi") {
    const L = raw.length;
    if (L >= 2 && raw[L - 1].c === "ي" && raw[L - 1].m.join() === "sukun" && raw[L - 2].c === "ء" && raw[L - 2].m.includes("i"))
      raw.splice(L - 2, 2, { c: "ي", m: ["hamza", ...raw[L - 2].m] });
  }
  // Maghribi texts write ءَا at the start of a word as اٰ (a bare alif, then a dagger alif)
  if (enc === "maghribi") {
    const k = raw[0]?.c === "ا" ? 0 : (raw[1]?.c === "ا" && /^[وفبلك]$/.test(raw[0].c) ? 1 : -1);
    if (k >= 0 && !raw[k].wasl && !raw[k].m.includes("hamza") && raw[k].m.includes("dagger") && !raw[k].m.some((x) => x === "a" || x === "u" || x === "i"))
      raw[k] = { c: "ء", m: ["a", ...raw[k].m] };
  }
  // a hamza written over a dagger alif sits on that small alif, not on the letter before it
  for (let k = 0; k < raw.length; k++) {
    const m = raw[k].m, d = m.indexOf("dagger"), h = m.indexOf("hamza");
    if (d >= 0 && h > d && raw[k].c !== "_") {
      const after = m.slice(d + 1).filter((x) => x !== "low-dot" && x !== "high-dot");
      raw[k].m = [...m.slice(0, d), ...m.slice(d + 1).filter((x) => x === "low-dot" || x === "high-dot")];
      raw.splice(k + 1, 0, { c: "ا", m: after, small: true });
      k++;
    }
  }
  // the vowel written after a small waw, yāʾ or nūn is that letter's own (our يُحْۦِىَ: ح then يِ)
  for (let k = 0; k < raw.length; k++) {
    const u = raw[k];
    if (u.c === "_") continue;
    const idx = u.m.findIndex((x) => x === "small-waw" || x === "small-yeh" || x === "small-noon");
    if (idx < 0) continue;
    const after = u.m.slice(idx + 1);
    if (!after.some((x) => ["a", "u", "i", "an", "un", "in", "shadda", "sukun"].includes(x))) continue;
    const letter = { "small-waw": "و", "small-yeh": "ي", "small-noon": "ن" }[u.m[idx]];
    u.m = u.m.slice(0, idx);
    raw.splice(k + 1, 0, { c: letter, m: after, small: true });
  }
  // seats, tatweel, small letters
  const out = [];
  for (const u of raw) {
    const m = u.m;
    const small = m.filter((x) => x === "dagger" || x === "small-waw" || x === "small-yeh" || x === "small-noon");
    const rest = m.filter((x) => !small.includes(x));
    if (u.c === "_") {
      if (rest.includes("hamza")) out.push({ c: "ء", m: rest.filter((x) => x !== "hamza") });
      else if (small.length && small[0] !== "dagger") { out.push({ c: { "small-waw": "و", "small-yeh": "ي", "small-noon": "ن" }[small[0]], m: rest }); small.shift(); }
      else if (out.length) out[out.length - 1].m.push(...rest);
    } else if (rest.includes("hamza")) {
      const r = rest.filter((x) => x !== "hamza");
      if (u.c === "ا" && r.includes("madda")) {            // أٓ is ءا
        out.push({ c: "ء", m: [...r.filter((x) => x !== "madda" && x !== "a"), "a"] }); out.push({ c: "ا", m: [] });
      } else if (u.c === "ء") out.push({ c: "ء", m: r });
      else { out.push({ c: u.c, m: [], seat: true, small: u.small }); out.push({ c: "ء", m: r }); }
    } else out.push({ c: u.c, m: rest, wasl: u.wasl, small: u.small });
    for (const x of small) out.push({ c: { dagger: "ا", "small-waw": "و", "small-yeh": "ي", "small-noon": "ن" }[x], m: [], small: true });
  }
  // a bare yāʾ carrying a dagger alif inside a word is only its seat (صَىٰحِبَىِ is صَٰحِبَيِ)
  for (let k = out.length - 3; k >= 0; k--) {
    if (out[k].c === "ي" && !out[k].m.length && !out[k].small && out[k + 1].small && out[k + 1].c === "ا") out.splice(k, 1);
  }
  // a double alif (a dagger alif beside a written one) is one letter
  const merged = [];
  for (const u of out) {
    const p = merged[merged.length - 1];
    if (p && p.c === "ا" && u.c === "ا") { p.m.push(...u.m); p.wasl ||= u.wasl; } else merged.push(u);
  }
  // marks → the compared set
  for (const u of merged) {
    const m = new Set();
    let vowel = null;
    for (const x of u.m) if (x === "a" || x === "u" || x === "i") vowel = x;
    for (const x of u.m) {
      if (["a", "u", "i", "an", "un", "in", "shadda"].includes(x)) m.add(x);
      else if (x === "low-dot") m.add("imala");
      else if (x === "high-dot") m.add("ishmam");
      else if (x === "low-mim") { if (!vowel && !u.m.some((y) => y === "an" || y === "un" || y === "in")) m.add("imala"); else m.add("mim"); }
      else if (x === "mim") m.add("mim");
    }
    // tanwin before ب: a short vowel and a small mim is the tanwin
    if (m.has("mim")) { for (const [v, t] of [["a", "an"], ["u", "un"], ["i", "in"]]) if (m.has(v)) { m.delete(v); m.add(t); } m.delete("mim"); }
    u.dot = u.m.includes("low-dot") || u.m.includes("high-dot");
    u.raw = u.m; u.m = m;
  }
  // tanwin written on a final alif or yāʾ belongs to the letter before it
  const L = merged.length;
  if (L >= 2 && (merged[L - 1].c === "ا" || merged[L - 1].c === "ي") && merged[L - 1].m.has("an") && !merged[L - 2].m.has("an")) {
    merged[L - 1].m.delete("an"); merged[L - 2].m.add("an");
  }
  // the alif that carries tanwin fatḥ is only its support (ثَمُودًا, مَرَضًا)
  if (L >= 2 && merged[L - 1].c === "ا" && !merged[L - 1].m.size && merged[L - 2].m.has("an")) merged.pop();
  return merged;
}
export const unitKey = (us) => us.map((u) => u.c + (u.m.size ? `[${[...u.m].sort().join(",")}]` : "")).join(" ");
// the key a word is looked up by: letters and vowels, without the pronunciation-only signs and
// without a first letter's shadda (that is the previous word merging into it)
export const lookupKey = (us) => us.map((u, k) => {
  const m = [...u.m].filter((x) => x !== "imala" && x !== "ishmam" && !(k === 0 && x === "shadda")).sort();
  return u.c + (m.length ? `[${m.join(",")}]` : "");
}).join(" ");
export const unitLetters = (us) => us.map((u) => u.c).join("");

const VOWELS = ["a", "u", "i", "an", "un", "in"];
const vset = (u) => VOWELS.filter((v) => u.m.has(v)).join("");

// Align two unit lists by letter (edit distance), then name what differs. Returns
// { label, detail } where label is one of: same, letters, hamza-added, hamza-dropped, alif,
// vowels, silah, imala, ishmam, connected. `a` is the reference (our Ḥafṣ word), `b` the reading.
const PRIORITY = ["letters", "hamza-added", "hamza-dropped", "alif", "vowels", "silah", "imala", "ishmam", "connected"];
export function compareUnits(a, b, { inl = false, firstShadda = true } = {}) {
  const n = a.length, m = b.length;
  const D = Array.from({ length: n + 1 }, () => new Float64Array(m + 1));
  const indel = (u) => (u.seat ? 0.5 : u.c === "ا" || u.c === "ء" ? 0.9 : 1);
  for (let i = 1; i <= n; i++) D[i][0] = D[i - 1][0] + indel(a[i - 1]);
  for (let j = 1; j <= m; j++) D[0][j] = D[0][j - 1] + indel(b[j - 1]);
  for (let i = 1; i <= n; i++) for (let j = 1; j <= m; j++) {
    const sub = a[i - 1].c === b[j - 1].c ? 0 : 1.2;
    D[i][j] = Math.min(D[i - 1][j - 1] + sub, D[i - 1][j] + indel(a[i - 1]), D[i][j - 1] + indel(b[j - 1]));
  }
  const ops = [];
  for (let i = n, j = m; i > 0 || j > 0;) {
    if (i > 0 && j > 0 && D[i][j] === D[i - 1][j - 1] + (a[i - 1].c === b[j - 1].c ? 0 : 1.2)) { ops.push({ t: a[i - 1].c === b[j - 1].c ? "m" : "s", i: i - 1, j: j - 1 }); i--; j--; }
    else if (i > 0 && D[i][j] === D[i - 1][j] + indel(a[i - 1])) { ops.push({ t: "d", i: i - 1 }); i--; }
    else { ops.push({ t: "n", j: j - 1 }); j--; }
  }
  ops.reverse();
  const finds = [];   // { label, text, op }
  const dropAt = [];  // where in a (our word) a hamza is dropped or replaced
  const add = (label, text, k) => finds.push({ label, text, k });
  const lastA = n - 1, lastB = m - 1;
  // a letter left wholly unmarked (no vowel, no sukun)
  const bare = (u) => !u.raw.some((r) => ["a", "u", "i", "an", "un", "in", "shadda", "sukun", "silent", "low-dot", "high-dot", "low-mim"].includes(r));
  let lastJ = -1;
  ops.forEach((op, k) => {
    if (op.j !== undefined) lastJ = op.j;
    if (op.t === "m") {
      const x = a[op.i], y = b[op.j];
      if (x.c === "ا") return;                          // an alif's marks are notation
      const first = op.i === 0 && op.j === 0;
      if (x.m.has("imala") !== y.m.has("imala")) add("imala", `imala ${y.c}`, k);
      if (x.m.has("ishmam") !== y.m.has("ishmam")) add("ishmam", `ishmam ${y.c}`, k);
      let vx = vset(x), vy = vset(y);
      // the imāla or ishmām sign stands in for the vowel it colours
      if ((x.m.has("imala") || x.m.has("ishmam")) && !vx) vx = vy;
      if ((y.m.has("imala") || y.m.has("ishmam")) && !vy) vy = vx;
      // a first letter's shadda is the previous word merging into it: compared, except for lookup
      const sx = (!first || firstShadda) && x.m.has("shadda"), sy = (!first || firstShadda) && y.m.has("shadda");
      if (vx === vy && sx === sy) return;
      if (inl) return;
      if (first && vx === vy) { add("connected", `joined ${y.c}${sy ? "+sh" : "-sh"}`, k); return; }
      const isLast = op.i === lastA || op.j === lastB;
      if (isLast && (!vx || !vy) && sx === sy) {
        // the last letter: the open or closed yāʾ of "my" is a vowel; a joining vowel our word lacks
        // (naql, a lengthened -hum) is connected speech; a vowel the reading drops is a different
        // ending, unless the letter is left unmarked, merged into the next word (idghām)
        if (x.c === "ي") add("vowels", `ي ${vx || "0"}→${vy || "0"}`, k);
        else if (!vx || bare(y)) add("connected", `final ${x.c} ${vx || "0"}→${vy || "0"}`, k, { joinVowel: !vx });
        else add("vowels", `final ${x.c} ${vx}→0`, k);
        if (!vx && vy) finds[finds.length - 1].gain = vy;
        return;
      }
      // the Maghribi files leave the doubled lām of ٱللَّه, ٱلَّذِى, ٱلَّتِى unmarked
      if (x.c === "ل" && (bare(x) || bare(y))) return;
      // a letter merged into this one (idghām): the letter before is left unmarked and this one doubled
      if (vx === vy && sx !== sy && op.i > 0 && op.j > 0) {
        const px = a[op.i - 1], py = b[op.j - 1];
        if ((sy && bare(py) && !bare(px)) || (sx && bare(px) && !bare(py))) { add("connected", `idgham ${py.c}${y.c}`, k); return; }
      }
      add("vowels", `${x.c} ${vx || "0"}${sx ? "+sh" : ""}→${vy || "0"}${sy ? "+sh" : ""}`, k);
      if (!vx && vy && sx === sy) finds[finds.length - 1].gain = vy;
    } else if (op.t === "s") {
      const x = a[op.i], y = b[op.j];
      if (inl) return;
      if (x.c === "ء" && y.c !== "ء") dropAt.push(op.i);
      if (x.c === "ء" || y.c === "ء") add(y.c === "ء" ? "hamza-added" : "hamza-dropped", `${x.c}→${y.c}`, k);
      else add("letters", `${x.c}→${y.c}`, k);
    } else {
      const u = op.t === "d" ? a[op.i] : b[op.j];
      const at = op.t === "d" ? op.i : op.j, len = op.t === "d" ? n : m;
      if (inl) return;
      const side = op.t === "d" ? a : b;
      // a small letter just before a hamza is its seat, written in one text and not the other
      if (u.small && side[at + 1]?.c === "ء") return;
      if (u.seat) return;                                // a hamza's seat, written one way or another
      if (u.c === "ء") {
        // a dot on the seat beside a missing hamza: it is softened (tashīl), not gone
        const soft = op.t === "d" && [b[lastJ], b[lastJ + 1]].some((x) => x?.dot);
        // naql: the hamza is dropped and its vowel moves to the letter before it; that vowel is
        // part of the dropped hamza, not a vowel of its own
        let naql = false;
        if (op.t === "d") {
          const hv = vset(u);
          for (let q = finds.length - 1; q >= 0 && finds[q].k >= k - 2; q--) {
            if (finds[q].gain && finds[q].gain === hv) { finds.splice(q, 1); naql = true; break; }
          }
        }
        if (op.t === "d") dropAt.push(op.i);
        add(op.t === "n" ? "hamza-added" : "hamza-dropped", `${op.t === "n" ? "+" : "-"}ء${soft ? " (tashil)" : ""}${naql ? " (naql)" : ""}`, k);
      } else if (u.c === "ا") add("alif", `${op.t === "n" ? "+" : "-"}ا`, k);
      else if ((u.c === "و" || u.c === "ي") && at === len - 1 && at > 0 && /[مه]/.test(side[at - 1].c)) add("silah", `${op.t === "n" ? "+" : "-"}${u.c} silah`, k);
      else add("letters", `${op.t === "n" ? "+" : "-"}${u.c}`, k);
    }
  });
  const found = new Set(finds.map((x) => x.label));
  const detail = finds.map((x) => x.text);
  // a hamza both added and dropped in one word is a different spelling of the letters
  if (found.has("hamza-added") && found.has("hamza-dropped")) { found.delete("hamza-added"); found.delete("hamza-dropped"); found.add("letters"); }
  const label = PRIORITY.find((p) => found.has(p)) ?? "same";
  return { label, detail: detail.join("; "), labels: [...found], dropAt };
}

// ── at-Taysīr transliteration ───────────────────────────────────────────────
// Conventions found in the data: ē (full imāla) and æ (taqlīl) of a long ā, e and ä of a short a;
// s(ṣ) a ṣād read as sīn, z(ṣ) a ṣād read towards zāy (ishmām); "…" the word is not read;
// "*" a footnote mark; ă ĭ · ՚ and a tab are stray characters found in the reference as well.
export function cleanTranslit(t) {
  return (t ?? "").replace(/\t.*$/s, "").replace(/[*·]/g, "").replace(/՚/g, "ʾ").trim();
}
// for equality: ī followed by y is i + yy (ṣilīyan is ṣiliyyan), ū + w is u + ww
export function normTranslit(t) {
  return cleanTranslit(t).toLowerCase().replace(/ă/g, "a").replace(/ĭ/g, "i")
    .replace(/īy/g, "iyy").replace(/ūw/g, "uww").replace(/\s+/g, " ");
}
export const splitAlternatives = (t) => String(t).split(/\s*[|/]\s*/).map((x) => x.trim()).filter(Boolean);

const T_CONS = new Set([..."ʾbtṯǧḥḫdḏrzsšṣḍṭẓʿġfqklmnhwyZ"]);
const T_VOW = { a: "a", i: "i", u: "u", "ā": "ā", "ī": "ī", "ū": "ū", "ē": "ē", "æ": "ē", e: "e", "ä": "e" };
// a transliterated word as units {c, sh, v}: consonant (Z = ṣād with ishmām), doubled, vowel after it
export function parseTranslit(t) {
  const s = normTranslit(t).replace(/s\(ṣ\)/g, "s").replace(/z\(ṣ\)/g, "Z")
    .replace(/\(w\)/g, "°").replace(/\(([aiu])\)/g, "$1°")
    .replace(/-(?=[aiuāīūēæeä].)/g, "‡")   // a hyphen before a vowel inside the word: a softened hamza
    .replace(/[-\s]/g, "");
  if (!s || /[^ʾbtṯǧḥḫdḏrzsšṣḍṭẓʿġfqklmnhwyZaiuāīūēæeä°‡]/.test(s)) return null;
  const us = [];
  for (const ch of s) {
    const p = us[us.length - 1];
    if (ch === "°") { if (!p) return null; p.ish = true; continue; }   // ishmām / ikhtilās on this letter
    if (ch === "‡") { us.push({ c: "ʾ", sh: false, v: "", soft: true }); continue; }
    if (T_CONS.has(ch)) {
      if (p && p.c === ch && p.v === "" && !p.sh) { p.sh = true; continue; }
      us.push({ c: ch, sh: false, v: "" });
    } else {
      const v = T_VOW[ch];
      if (!p) { us.push({ c: null, sh: false, v }); continue; }
      if (p.v === "") { p.v = v; continue; }
      if ((v === "i" || v === "u") && /^[ae]$/.test(p.v)) { us.push({ c: v === "i" ? "y" : "w", sh: false, v: "" }); continue; }
      us.push({ c: "ʾ", sh: false, v, soft: true });   // two vowels meeting: the hamza between them is softened
      continue;
    }
  }
  return us;
}

// ── a reading in Arabic, made from the Ḥafṣ word ────────────────────────────
// The reference transliteration is aligned with our Ḥafṣ word letter by letter; then only what the
// reading changes (a vowel, a doubling, a long vowel, a letter more, less or other) is changed in
// the Arabic. Everything the two share keeps our spelling. Output is in our notation.
const AR = { "ʾ": "ء", b: "ب", t: "ت", "ṯ": "ث", "ǧ": "ج", "ḥ": "ح", "ḫ": "خ", d: "د", "ḏ": "ذ", r: "ر", z: "ز", s: "س",
  "š": "ش", "ṣ": "ص", Z: "ص", "ḍ": "ض", "ṭ": "ط", "ẓ": "ظ", "ʿ": "ع", "ġ": "غ", f: "ف", q: "ق", k: "ك", l: "ل", m: "م",
  n: "ن", h: "ه", w: "و", y: "ي" };
const BASE_CONS = { "ء": "ʾ", "أ": "ʾ", "إ": "ʾ", "ؤ": "ʾ", "ئ": "ʾ", "ة": "t", "ى": "y", "ی": "y" };
for (const [k, v] of Object.entries(AR)) if (!BASE_CONS[v]) BASE_CONS[v] = k === "Z" ? "ṣ" : k;
const SHORT = /[ًٌٍَُِْۡ]/g;
const isBase = (ch) => /[ء-غف-يٱ-ۓـ ۥۦۧۨ]/.test(ch);
function clustersOf(text) {
  const out = [];
  for (const ch of (text ?? "").normalize("NFC")) {
    if (isBase(ch) || !out.length) out.push({ b: ch, m: isBase(ch) ? "" : ch });
    else out[out.length - 1].m += ch;
  }
  return out;
}
const hasHamza = (cl) => /[ءأإؤئ]/.test(cl.b) || /[ٕٔ]/.test(cl.m) || (cl.b === "ا" && cl.m.includes("۬"));
const SMALL_CONS = { "ۥ": "w", "ۦ": "y", "ۧ": "y", "ۨ": "n" };
const consOf = (cl) => (hasHamza(cl) ? "ʾ" : cl.b === "ص" && cl.m.includes("ۜ") ? "s" : SMALL_CONS[cl.b] ?? BASE_CONS[cl.b] ?? null);
const vowelMark = (cl) => (cl.m.match(/[َُِ]/) ?? [""])[0];
const tanwinOf = (cl) => (cl.m.match(/[ًٌٍ]/) ?? [null])[0];
const LONG_LETTER = { "ā": /^[اىٱآ]$/, "ē": /^[اىآ]$/, "ī": /^[يىۦۧ]$/, "ū": /^[وۥ]$/ };
const bareLetter = (cl) => !/[َُِّ]/.test(cl.m);
function skippable(cls, j) {
  const cl = cls[j];
  if (cl.b === " " || cl.b === "ٱ" || (cl.b === "ـ" && !hasHamza(cl))) return true;
  if (/[۟۠]/.test(cl.m)) return true;
  if (/^[اآوي ىۥۦۧ]$/.test(cl.b) && bareLetter(cl) && !hasHamza(cl)) return true;
  if (cl.b === "ل" && cls[j + 1] && /ّ/.test(cls[j + 1].m) && !/[َُِ]/.test(cl.m)) return true;   // ٱل before a sun letter
  return false;
}

// unit i of the transliteration ↔ clusters of the Arabic word
function alignTranslit(us, cls) {
  const n = us.length, m = cls.length, INF = 1e9;
  const D = Array.from({ length: n + 1 }, () => new Float64Array(m + 1).fill(INF));
  const B = Array.from({ length: n + 1 }, () => new Array(m + 1));
  D[0][0] = 0;
  for (let i = 0; i <= n; i++) for (let j = 0; j <= m; j++) {
    const d = D[i][j];
    if (d >= INF) continue;
    const relax = (ii, jj, c, how) => { if (d + c < D[ii][jj]) { D[ii][jj] = d + c; B[ii][jj] = { i, j, how }; } };
    if (j < m) relax(i, j + 1, skippable(cls, j) ? 0.3 : 2, "skip");
    if (i < n) {
      const u = us[i];
      // the n of tanwin, maybe with the vowel that joins it to the next word (fatīlan-i)
      const isTanwinN = u.c === "n" && (!u.v || /^[aiu]$/.test(u.v)) && !u.sh && i === n - 1 && j > 0 && tanwinOf(cls[j - 1]);
      relax(i + 1, j, isTanwinN ? 0 : 2, isTanwinN ? "tanwin" : "drop");
      if (j < m && u.c) {
        const cc = consOf(cls[j]);
        const eq = cc === (u.c === "Z" ? "ṣ" : u.c) || (u.c === "t" && cls[j].b === "ة") || (u.c === "h" && cls[j].b === "ة");
        const c = eq ? 0 : 2.5;
        relax(i + 1, j + 1, c, "match");
        // its long vowel written as the next letter
        if (j + 1 < m && LONG_LETTER[u.v]?.test(cls[j + 1].b) && bareLetter(cls[j + 1]) && !hasHamza(cls[j + 1])) relax(i + 1, j + 2, c, "matchL");
      }
    }
  }
  if (D[n][m] >= INF) return null;
  const map = us.map(() => ({ cj: -1, lj: -1, tanwin: false }));
  for (let i = n, j = m; i > 0 || j > 0;) {
    const b = B[i][j];
    if (b.how === "match") map[b.i].cj = b.j;
    else if (b.how === "matchL") { map[b.i].cj = b.j; map[b.i].lj = b.j + 1; }
    else if (b.how === "tanwin") map[b.i].tanwin = true;
    i = b.i; j = b.j;
  }
  return { map, cost: D[n][m] };
}

// aTanwin: the index of a's tanwin n, which should not stand in for a written nūn of the reading
function editUnits(a, b, aTanwin = -1) {
  const n = a.length, m = b.length;
  const same = (x, y) => x.c === y.c && x.v === y.v && x.sh === y.sh && !!x.ish === !!y.ish && !!x.soft === !!y.soft;
  const subc = (x, y, i) => (same(x, y) ? 0 : (x.c === y.c ? 0.4 : 1.1) + (i === aTanwin ? 0.3 : 0));
  const D = Array.from({ length: n + 1 }, (_, i) => Float64Array.from({ length: m + 1 }, (_, j) => (i === 0 ? j : j === 0 ? i : 0)));
  for (let i = 1; i <= n; i++) for (let j = 1; j <= m; j++) D[i][j] = Math.min(D[i - 1][j - 1] + subc(a[i - 1], b[j - 1], i - 1), D[i - 1][j] + 1, D[i][j - 1] + 1);
  const ops = [];
  for (let i = n, j = m; i > 0 || j > 0;) {
    if (i > 0 && j > 0 && D[i][j] === D[i - 1][j - 1] + subc(a[i - 1], b[j - 1], i - 1)) { ops.push({ t: "m", i: i - 1, j: j - 1 }); i--; j--; }
    else if (i > 0 && D[i][j] === D[i - 1][j] + 1) { ops.push({ t: "d", i: i - 1 }); i--; }
    else { ops.push({ t: "n", j: j - 1 }); j--; }
  }
  return ops.reverse();
}

const MARK_OF = { a: "َ", "ā": "َ", i: "ِ", "ī": "ِ", u: "ُ", "ū": "ُ" };
const TAN_OF = { a: "ً", i: "ٍ", u: "ٌ" };
const LONG_OF = { "ā": "ا", "ī": "ي", "ū": "و", "ē": "ا" };
const shortOf = (v) => ({ "ā": "a", "ī": "i", "ū": "u", "ē": "e" })[v] ?? v;
const isLong = (v) => /[āīūē]/.test(v);
function hamzaLetter(v, first, afterLong = false) {
  if (first) return v === "ā" ? "ء" : shortOf(v) === "i" ? "إ" : "أ";
  if (afterLong) return "ء";                       // after a long vowel the hamza stands alone (نَبِىٓءٍ)
  return shortOf(v) === "i" ? "ئ" : shortOf(v) === "u" ? "ؤ" : "ء";
}
function setVowel(cl, v, { tanwin = false } = {}) {
  cl.m = cl.m.replace(SHORT, "").replace(/[ٰۥۦ۪]/g, "");
  if (tanwin && TAN_OF[shortOf(v)]) { cl.m += TAN_OF[shortOf(v)]; return; }
  if (v === "e" || v === "ē") cl.m += "۪";        // imāla: the sign in place of the fatha
  else if (MARK_OF[v]) cl.m += MARK_OF[v];
  else if (v === "") cl.m += "ْ";
}

// a transliterated word in Arabic from nothing (only for a word the reading adds)
function fromScratch(t) {
  const us = parseTranslit(t);
  if (!us) return null;
  let s = "";
  us.forEach((u, k) => {
    const c = { b: u.c === null ? "ا" : u.c === "ʾ" ? hamzaLetter(u.v, k === 0, isLong(us[k - 1]?.v ?? "")) : AR[u.c], m: "" };
    if (u.sh) c.m += "ّ";
    setVowel(c, u.v);
    s += c.b + c.m + (isLong(u.v) ? LONG_OF[u.v] : "");
  });
  return s.normalize("NFC");
}

// returns { arabic, cost } or null when the reference cannot be lined up with the Ḥafṣ word
export function softenY(refT, varT) {
  const r = cleanTranslit(refT).split("-"), v = cleanTranslit(varT).split("-");
  if (r.length !== v.length) return varT;
  for (let k = 1; k < v.length; k++) if (/^ʾ[aiuāīū]/.test(r[k]) && /^[yw][aiuāīū]/.test(v[k]) && r[k].slice(1) === v[k].slice(1)) v[k] = v[k].slice(1);
  return v.join("-");
}
export function convertReading(hafsArabic, refTranslit, varTranslit, { inl = false } = {}) {
  if (cleanTranslit(varTranslit) === "…") return { arabic: null, omitted: true };
  varTranslit = softenY(refTranslit, varTranslit);
  if (inl) return convertInitials(hafsArabic, refTranslit, varTranslit);
  // a word the reading adds before or after ours (min taḥtihā for taḥtahā)
  const rt = cleanTranslit(refTranslit).split(/\s+/), vt = cleanTranslit(varTranslit).split(/\s+/);
  if (rt.length === 1 && vt.length === 2) {
    const cost = (x) => { const a = parseTranslit(refTranslit), b = parseTranslit(x); return a && b ? editUnits(a, b).filter((o) => o.t !== "m").length : 99; };
    const k = cost(vt[0]) <= cost(vt[1]) ? 0 : 1;
    const main = convertWord(hafsArabic, refTranslit, vt[k]), extra = fromScratch(vt[1 - k]);
    if (!main || !extra) return null;
    return { arabic: k === 0 ? `${main.arabic} ${extra}` : `${extra} ${main.arabic}`, cost: main.cost };
  }
  return convertWord(hafsArabic, refTranslit, varTranslit);
}

// the disjoined letters are spelt by their names (ʾalif-lām-rā); a reading of them differs only
// by imāla of a name's vowel (ʾalif-lām-rē), which is marked on that letter
function convertInitials(hafsArabic, refT, varT) {
  const rn = cleanTranslit(refT).split("-"), vn = cleanTranslit(varT).split("-");
  const cls = clustersOf(hafsArabic);
  const letterIdx = cls.map((c, k) => (/[ء-غف-يٱ]/.test(c.b) ? k : -1)).filter((k) => k >= 0);
  if (rn.length !== vn.length || rn.length !== letterIdx.length) return null;
  let joined = false;
  for (let k = 0; k < rn.length; k++) {
    if (rn[k] === vn[k]) continue;
    const flat = (x) => x.replace(/[āēæeä]/g, "a");
    const a = flat(rn[k]), b = flat(vn[k]);
    if (a !== b && a.slice(0, -1) === b.slice(0, -1)) joined = true;   // a name's last letter merged into the next word (ṣāḏ ḏikru)
    else if (a !== b) return null;
    if (/[ēæeä]/.test(vn[k]) && !/[ēæeä]/.test(rn[k])) cls[letterIdx[k]].m += "۪";   // imāla of the name's vowel
  }
  return { arabic: cls.map((c) => c.b + c.m).join("").normalize("NFC"), cost: 0, joined };
}

function convertWord(hafsArabic, refTranslit, varTranslit) {
  const R = parseTranslit(refTranslit), V = parseTranslit(varTranslit);
  if (!R || !V) return null;
  const cls = clustersOf(hafsArabic);
  const al = alignTranslit(R, cls);
  if (!al || al.cost >= 2) return null;
  const { map } = al;
  const out = cls.map((c) => ({ ...c, del: false, after: [] }));
  const lastCl = (i) => (map[i].lj >= 0 ? map[i].lj : map[i].cj);
  const ops = editUnits(R, V, map.findIndex((x) => x.tanwin));
  const used = new Set(map.flatMap((x) => [x.cj, x.lj]).filter((x) => x >= 0));
  const lastVowelled = (from) => {
    for (let p = from; p >= 0; p--) {
      for (let q = out[p].after.length - 1; q >= 0; q--) if (vowelMark(out[p].after[q])) return out[p].after[q];
      if (!out[p].del && vowelMark(out[p])) return out[p];
    }
    return null;
  };
  let anchor = -1;      // the cluster after which an inserted unit goes
  const head = [];      // units the reading adds before the first letter
  const build = (u, first, tanwin, afterLong) => {
    const c = { b: u.c === null || u.soft ? "ا" : u.c === "ʾ" ? hamzaLetter(u.v, first, afterLong) : AR[u.c], m: "" };
    if (u.c === "Z" || u.ish || u.soft) c.m += "۬";
    if (u.sh) c.m += "ّ";
    setVowel(c, u.v, { tanwin });
    const res = [c];
    if (isLong(u.v)) res.push({ b: LONG_OF[u.v], m: "" });
    return res;
  };
  for (let k = 0; k < ops.length; k++) {
    const op = ops[k];
    if (op.t === "m") {
      const r = R[op.i], v = V[op.j], mp = map[op.i];
      if (mp.tanwin) { anchor = Math.max(anchor, mp.cj); continue; }
      if (mp.cj < 0) return null;
      const cl = out[mp.cj];
      if (r.c !== v.c && v.c === "n" && !v.v && op.j === V.length - 1 && /^[aiu]$/.test(V[op.j - 1]?.v ?? "") && anchor >= 0) {
        cl.del = true; if (mp.lj >= 0) out[mp.lj].del = true;
        const pc = lastVowelled(anchor), vm = pc ? vowelMark(pc) : "";
        if (vm) pc.m = pc.m.replace(vm, { "َ": "ً", "ُ": "ٌ", "ِ": "ٍ" }[vm]);
        continue;
      }
      // a hamza that becomes the word's first letter sits on an alif
      if (v.c === "ʾ" && r.c === "ʾ" && op.j === 0 && op.i > 0 && cl.b === "ء" && !v.soft) cl.b = hamzaLetter(v.v, true);
      if (r.c !== v.c) {
        cl.b = v.c === "ʾ" ? hamzaLetter(v.v, op.j === 0, isLong(V[op.j - 1]?.v ?? "")) : AR[v.c] ?? cl.b;
        cl.m = cl.m.replace(/[ٕٔ]/g, "");
        if (v.c === "Z") cl.m += "۬";
        cl.m = cl.m.replace(/ۜ/g, "");                 // the sign that a ṣād is read as sīn goes with the letter
      }
      if (r.sh !== v.sh) cl.m = v.sh ? cl.m + "ّ" : cl.m.replace(/ّ/g, "");
      // ishmām / ikhtilās: the Complex's dot on the letter (يَه۬دِّے, س۬ےٓءَ)
      if (!!r.ish !== !!v.ish) cl.m = v.ish ? cl.m + "۬" : cl.m.replace(/۬/g, "");
      // a softened hamza (tashīl): the Complex writes a bare alif with its dot (ءَا۬نذَرۡتَهُمۡ)
      if (v.c === "ʾ" && !!r.soft !== !!v.soft) {
        if (v.soft) { cl.b = "ا"; cl.m = cl.m.replace(/[ٕٔ۬]/g, "") + "۬"; }
        else { cl.b = hamzaLetter(v.v, op.j === 0, isLong(V[op.j - 1]?.v ?? "")); cl.m = cl.m.replace(/۬/g, ""); }
      }
      // does this unit carry the word's tanwin?
      const tanR = op.i + 1 < R.length && map[op.i + 1].tanwin;
      const nextOp = ops[k + 1];
      const tanV = tanR && nextOp && nextOp.t === "m" && map[nextOp.i]?.tanwin;
      if (r.v !== v.v || tanR !== !!tanV) {
        setVowel(cl, v.v, { tanwin: !!tanV });
        if (v.c === "ʾ" && /[أإ]/.test(cl.b)) cl.b = v.v === "ā" && op.j === 0 ? "ء" : shortOf(v.v) === "i" ? "إ" : "أ";
        if (tanR && !tanV && !V[op.j + 1]) { /* tanwin dropped and nothing follows */ }
        // the long vowel: written as a letter after, or as a small letter on this one
        const wasLong = isLong(r.v), nowLong = isLong(v.v);
        const nx = mp.cj + 1;
        if (tanR && !(tanV && shortOf(v.v) === "a") && /ً/.test(cls[mp.cj].m) && nx < out.length && !used.has(nx) && cls[nx].b === "ا" && bareLetter(cls[nx])) out[nx].del = true;
        if (wasLong && !nowLong && mp.lj >= 0 && op.j === V.length - 1 && op.i === R.length - 1 && /[يىاو]/.test(cls[mp.lj].b)) {
          const L = out[mp.lj];
          if (shortOf(v.v) === "a" || shortOf(v.v) === "e") { L.b = /[يى]/.test(cls[mp.lj].b) ? "ى" : "ا"; if (L.b === "ى") L.m = L.m.replace(/ٰ/g, "") + "ٰ"; }
          else if (shortOf(v.v) === "i") L.b = "ي"; else if (shortOf(v.v) === "u") L.b = "و";
        } else if (wasLong && !nowLong && mp.lj >= 0) out[mp.lj].del = true;
        else if (wasLong && nowLong && mp.lj >= 0 && shortOf(r.v) !== shortOf(v.v) && !(r.v === "ā" && v.v === "ē")) {
          const L = out[mp.lj];
          if ((v.v === "ā" || v.v === "ē") && /[يى]/.test(cls[mp.lj].b) && mp.lj === out.length - 1) { L.b = "ى"; L.m = L.m.replace(/ٰ/g, "") + "ٰ"; }
          else { L.b = LONG_OF[v.v]; L.m = L.m.replace(/ٰ/g, ""); }
        } else if (!wasLong && nowLong) {
          const lastUnit = op.j === V.length - 1;
          if (nx < out.length && !used.has(nx) && LONG_LETTER[v.v]?.test(cls[nx].b) && bareLetter(cls[nx]) && !hasHamza(cls[nx])) {
            used.add(nx); out[nx].m = out[nx].m.replace(/[۟۠]/g, ""); anchor = Math.max(anchor, nx);
            if ((v.v === "ā" || v.v === "ē") && cls[nx].b === "ى" && !/ٰ/.test(out[nx].m)) out[nx].m += "ٰ";
          } else if (lastUnit && /[مه]/.test(cl.b) && (v.v === "ū" || v.v === "ī")) cl.m += v.v === "ū" ? "ۥ" : "ۦ";   // silah
          else cl.after.push({ b: LONG_OF[v.v], m: "" });
        } else if (wasLong && nowLong && mp.lj < 0 && (r.v === "ā" || r.v === "ē") && /[ٰ]/.test(cls[mp.cj].m)) cl.m += "ٰ";
        else if (wasLong && nowLong && mp.lj < 0 && /[ۥۦ]/.test(cls[mp.cj].m)) cl.m += cls[mp.cj].m.match(/[ۥۦ]/)[0];
      }
      anchor = Math.max(anchor, lastCl(op.i));
    } else if (op.t === "d") {
      const mp = map[op.i];
      if (mp.tanwin) {
        // the reading has no tanwin here: the vowel stays plain
        const prev = out[map[op.i - 1]?.cj];
        if (prev) { const t = tanwinOf(prev); if (t) prev.m = prev.m.replace(t, { "ً": "َ", "ٌ": "ُ", "ٍ": "ِ" }[t]); }
        continue;
      }
      if (mp.cj < 0) return null;
      const nextJ = ops.slice(k + 1).find((o) => o.j !== undefined)?.j;
      if (R[op.i].c === "ʾ" && /[أإا]/.test(cls[mp.cj].b) && nextJ !== undefined && V[nextJ].v === "" && mp.lj < 0) { out[mp.cj].b = "ٱ"; out[mp.cj].m = ""; }
      else { out[mp.cj].del = true; if (mp.lj >= 0) out[mp.lj].del = true; }
      anchor = Math.max(anchor, lastCl(op.i));
    } else {
      const v = V[op.j];
      // a final n that the reading adds after a vowel is tanwin
      if (v.c === "n" && !v.v && op.j === V.length - 1 && anchor >= 0) {
        const cl = lastVowelled(anchor);
        const vm = cl ? vowelMark(cl) : "";
        if (vm) { cl.m = cl.m.replace(vm, { "َ": "ً", "ُ": "ٌ", "ِ": "ٍ" }[vm]); continue; }
      }
      // a letter our word writes but the reference does not read (عَهْدِى read ʿahdi) takes the
      // added consonant when it is the same letter (ʿahdiya: عَهْدِيَ)
      const nx = anchor + 1;
      if (v.c && nx < out.length && !used.has(nx) && !out[nx].del && consOf(cls[nx]) === (v.c === "Z" ? "ṣ" : v.c)) {
        const cl = out[nx];
        if (cl.b === "ى") cl.b = "ي";
        if (v.sh) cl.m += "ّ";
        setVowel(cl, v.v);
        if (isLong(v.v)) cl.after.push({ b: LONG_OF[v.v], m: "" });
        used.add(nx); anchor = nx;
        continue;
      }
      if (v.c === "ʾ" && !v.soft && v.v && nx < out.length && !used.has(nx) && !out[nx].del && out[nx].b === "ٱ") {
        const cl = out[nx];
        cl.b = hamzaLetter(v.v, op.j === 0, isLong(V[op.j - 1]?.v ?? "")); cl.m = "";
        setVowel(cl, v.v);
        if (isLong(v.v)) cl.after.push({ b: LONG_OF[v.v], m: "" });
        used.add(nx); anchor = nx;
        continue;
      }
      const add = build(v, op.j === 0, false, isLong(V[op.j - 1]?.v ?? ""));
      if (anchor < 0) head.push(...add); else out[anchor].after.push(...add);
    }
  }
  let s = head.map((x) => x.b + x.m).join("");
  for (const c of out) { if (!c.del) s += c.b + c.m; for (const x of c.after) s += x.b + x.m; }
  s = s.replace(/(?<=َ)ا(?=[ءأإؤئ]|ـٔ)/g, "آ");
  return { arabic: s.normalize("NFC"), cost: al.cost };
}

// ── is a converted word plausible? ──────────────────────────────────────────
// A word made from a transliteration is shown only when (1) its letters line up with that
// transliteration again, letter for letter, and (2) it has no shape that no printed text has:
// two vowels on one letter, a doubling with a sukun, a dagger alif under another vowel, a mark
// with no letter or a word opening on a sukun, and, around an alif or a hamza, a pair of
// neighbouring letters (with their marks) found nowhere in our text or the Complex's seven texts
// (أَا for ʾā, اا, a hamza on the wrong seat). `attested` is made by attestedShapes().
const SHAPE_BASE = (b) => (/[اٱآأإؤئءىوي]/.test(b) ? b : "C");
function shapeMarks(m) {
  let s = "";
  if (/َ/.test(m)) s += "a"; if (/ُ/.test(m)) s += "u"; if (/ِ/.test(m)) s += "i";
  if (/[ًࣰٗ]/.test(m)) s += "A"; if (/[ٌࣱٞ]/.test(m)) s += "U"; if (/[ٍࣲٖ]/.test(m)) s += "I";
  if (/ّ/.test(m)) s += "s"; if (/[ْۡ]/.test(m)) s += "o"; if (/[ٕٔ]/.test(m)) s += "h";
  if (/[۪ٜ]/.test(m)) s += "e"; if (/[۬۫]/.test(m)) s += "d"; if (/ٰ/.test(m)) s += "g"; if (/[ٓۤ]/.test(m)) s += "m";
  return s;
}
const shapeOf = (c) => SHAPE_BASE(c.b) + shapeMarks(c.m);
const shapesOfWord = (w) => clustersOf(w.replace(/[ۖ-ۛ]/g, "")).filter((c) => c.b !== "ـ" || /[ٕٔ]/.test(c.m)).map((c) => (c.b === "ـ" ? "ـ" + shapeMarks(c.m) : shapeOf(c)));
export function attestedShapes(texts) {
  const att = new Set();
  for (const t of texts) for (const w of String(t).split(/s+/)) {
    const k = shapesOfWord(w);
    k.forEach((x, i) => att.add((i === 0 ? "^" : k[i - 1]) + "|" + x));
    if (k.length) att.add(k[k.length - 1] + "|$");
  }
  return att;
}
const HAMZA_OR_ALIF = /^(?:[اٱآأإؤئء]|ـ)/;
// Our text's own spelling of a long vowel before a hamza: the long letter takes the madda (ىٓ, وٓ, آ)
// and a hamza inside the word after it sits on a seat (ـِٔ, ـَٔ). Tried, in that order, on a word
// whose shape is not attested; kept only when every shape of the result is attested.
const RESPELL = [
  (s) => s.replace(/(?<=[ًٌٍَُِ])ي(?=[ءأإؤئ]|ـٔ)/g, "ىٓ").replace(/(?<=[ُ])و(?=[ءأإؤئ]|ـٔ)/g, "وٓ").replace(/(?<=َ)ا(?=[ءأإؤئ]|ـٔ)/g, "آ"),
  (s) => RESPELL[0](s).replace(/(?<=[ىوا]ٓ)ء([َُِ])(?=[ء-ي])/g, "ـ$1ٔ").replace(/(?<=[ىوا]ٓ)[ئإ]([ِ])(?=[ء-ي])/g, "ـ$1ٔ").replace(/(?<=[ىوا]ٓ)[أؤ]([َُ])(?=[ء-ي])/g, "ـ$1ٔ"),
];
/** The word, or our text's spelling of it, when it is plausible: { arabic, respelt } | { reason } */
export function plausible(arabic, varTranslit, attested) {
  const first = checkConversion(arabic, varTranslit, attested);
  if (!first) return { arabic, respelt: false };
  if (first.startsWith("a shape")) for (const f of RESPELL) {
    const s = f(arabic).normalize("NFC");
    if (s !== arabic && !checkConversion(s, varTranslit, attested)) return { arabic: s, respelt: true };
  }
  return { reason: first };
}

/** null when the word is plausible, else what is wrong with it */
export function checkConversion(arabic, varTranslit, attested) {
  const V = parseTranslit(varTranslit);
  const cls = clustersOf(arabic);
  const al = V && alignTranslit(V, cls);
  if (!al || al.cost >= 1) return "its letters do not line up with the transliteration";
  for (const w of arabic.split(/\s+/)) {
    const cs = clustersOf(w);
    if (!cs.length) continue;
    if (!isBase(cs[0].b)) return "a mark with no letter";
    for (const c of cs) {
      if ((c.m.match(/[َُِ]/g) ?? []).length > 1) return "two vowels on one letter";
      if (/ّ/.test(c.m) && /[ْۡ]/.test(c.m)) return "a doubling with a sukun";
      if (/ٰ/.test(c.m) && /[ُِ]/.test(c.m)) return "a dagger alif under another vowel";
    }
    if (/[ْۡ]/.test(cs[0].m)) return "a word opening on a sukun";
    const k = shapesOfWord(w);
    for (let i = 0; i < k.length; i++) {
      const a = i === 0 ? "^" : k[i - 1], b = k[i];
      if ((HAMZA_OR_ALIF.test(a) || HAMZA_OR_ALIF.test(b)) && !attested.has(a + "|" + b)) return `a shape no printed text has (${a} then ${b})`;
    }
  }
  return null;
}

// ── what a transliteration difference is, read from the transliteration alone ─
// (used when no Arabic could be made for a reading)
export function kindFromTranslit(refT, varT) {
  if (cleanTranslit(varT) === "…") return "letters";
  varT = softenY(refT, varT);
  const R = parseTranslit(refT), V = parseTranslit(varT);
  if (!R || !V) return "letters";
  const ops = editUnits(R, V), found = new Set();
  for (const op of ops) {
    if (op.t === "m") {
      const r = R[op.i], v = V[op.j];
      if (r.c !== v.c) { found.add(r.c === "ʾ" || v.c === "ʾ" ? (v.c === "ʾ" ? "hamza-added" : "hamza-dropped") : (r.c === "ṣ" && v.c === "Z" ? "ishmam" : "letters")); }
      if (r.v !== v.v) {
        const tanwinJoin = op.i === R.length - 1 && op.j === V.length - 1 && r.c === "n" && /^[aiu]?$/.test(r.v) && /^[aiu]?$/.test(v.v) && /^[aiu]$/.test(R[op.i - 1]?.v ?? "");
        if (tanwinJoin) found.add("connected");            // the vowel that joins a tanwin to the next word
        else if ((r.v === "ā" && v.v === "ē") || (r.v === "a" && v.v === "e")) found.add("imala");
        else if (shortOf(r.v) === shortOf(v.v) && (r.v === "ā" || v.v === "ā")) found.add("alif");
        else if (op.j === V.length - 1 && op.i === R.length - 1 && /[mh]/.test(v.c) && (v.v === "ū" || v.v === "ī") && (!r.v || r.v === shortOf(v.v))) found.add("silah");
        else found.add("vowels");
      }
      if (r.sh !== v.sh) found.add("vowels");
      if (!!r.ish !== !!v.ish) found.add("ishmam");
      if (r.c === "ʾ" && v.c === "ʾ" && !!r.soft !== !!v.soft) found.add(v.soft ? "hamza-dropped" : "hamza-added");
    } else {
      const u = op.t === "d" ? R[op.i] : V[op.j];
      found.add(u.c === "ʾ" ? (op.t === "n" ? "hamza-added" : "hamza-dropped") : "letters");
    }
  }
  if (found.has("hamza-added") && found.has("hamza-dropped")) { found.delete("hamza-added"); found.delete("hamza-dropped"); found.add("letters"); }
  return [...PRIORITY].find((p) => found.has(p)) ?? "same";
}
