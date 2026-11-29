// Build the table of variant readings (qirāʾāt) in the TEST database: who reads each word of the
// Qur'an otherwise than our Ḥafṣ text, how, in Arabic, and whether our own corpus has the reading's
// word as written (under the same lemma, another lemma of the same root, or another root).
//
// Sources (all read-only; quran.db is opened read-only and never written):
//   at-Taysīr (ad-Dānī), seven readers and fourteen transmitters, from Corpus Coranicum via
//     Nizamani's dataset (sources/corpus-coranicum-variants/data/all_variants_fixed.json); the CSV
//     next to it gives only the reference transliteration (Ḥafṣ, Cairo 1924) per word.
//   the King Fahd Complex (KFGQPC) full texts of seven transmissions (sources/kfgqpc).
// Run qiraat-compare.mjs first (its `alignment` table maps Corpus Coranicum word numbers to ours).
// Writes reading_variant and reading_variant_reader into sources/qiraat-test.db (dropped and made
// again on every run; other tables are left alone).
//
//   node --no-warnings corpus-core/scripts/qiraat-build.mjs

import { DatabaseSync } from "node:sqlite";
import { readFileSync, writeFileSync } from "node:fs";
import * as L from "./qiraat-lib.mjs";

const n = (x) => (x ?? 0).toLocaleString("en");
const PRONUNCIATION = new Set(["silah", "imala", "connected", "ishmam"]);

// ── our words ───────────────────────────────────────────────────────────────
const { words, streams } = L.loadOurs();
const ourWord = (key, pos) => words.get(key)?.[pos - 1] ?? null;

// ── Corpus Coranicum numbering → ours ───────────────────────────────────────
const test = new DatabaseSync(L.TEST);
const ccMap = new Map();   // "key|ccpos" → { ours: [pos...], part, parts }
{
  const rows = test.prepare("SELECT verse_key, kind, our_positions, cc_positions FROM alignment ORDER BY rowid").all();
  for (let k = 0; k < rows.length; k++) {
    const r = rows[k];
    if (!r.cc_positions || !r.our_positions) continue;
    const ours = String(r.our_positions).split("+").map(Number), ccs = String(r.cc_positions).split("+").map(Number);
    // one of theirs standing for two of ours (73:20 أَلَّن for أَن لَّن): the next row is ours alone
    const nx = rows[k + 1];
    if (r.kind === "differ" && nx && nx.verse_key === r.verse_key && nx.kind === "only-ours") ours.push(...String(nx.our_positions).split("+").map(Number));
    ccs.forEach((cp, part) => ccMap.set(`${r.verse_key}|${cp}`, { ours, part, parts: ccs.length }));
  }
}
const toOurs = (key, cp) => ccMap.get(`${key}|${cp}`) ?? { ours: [cp], part: 0, parts: 1 };   // the CSV lost 2:185:35 and 12:110:11; their numbers are ours

// ── the reference transliteration (taisir_variants.csv, column 4) ───────────
const ref = new Map();
for (const l of readFileSync(`${L.CC}/taisir_variants.csv`, "utf8").replace(/^﻿/, "").split(/\r?\n/).slice(1)) {
  if (!l) continue; const f = l.split(","); ref.set(`${+f[0]}:${+f[1]}|${+f[2]}`, f[3]);
}
ref.set("2:185|35", "l-ʿusra"); ref.set("12:110|11", "fa-nuǧǧiya");   // the two words the CSV lost

// ── step 1: at-Taysīr, per transmitter and word ─────────────────────────────
// A transmitter's reading comes as two rows: one under the reader's name, immediately followed by the
// same words under "reader (transmitter)". The first is a copy, not a statement about both
// transmitters. A word the copy has and the transmitter's row lacks is the reader's (12:110 word 11,
// fa-nunǧī, for both of Ibn Kaṯīr's transmitters). A transmitter reads its own row where it has one
// for the word, otherwise the reader's rows.
const all = JSON.parse(readFileSync(`${L.CC}/all_variants_fixed.json`, "utf8"));
const taysir = new Map();   // "key|ccpos" → Map(transmitter → [alternative texts])
const notes = { copyExtras: [], copyMismatch: [], translitOnly: [], rawHafs: [] };
for (const e of all) {
  const key = `${e.surah}:${e.verse}`;
  const rows = e.variants.filter((r) => r.work.includes("Taisīr") && r.reader);
  const own = new Map(), shared = new Map();
  const add = (m, name, p, txt) => { if (!m.has(name)) m.set(name, new Map()); const w = m.get(name); if (!w.has(p)) w.set(p, []); w.get(p).push(txt); };
  for (let i = 0; i < rows.length; i++) {
    const r = rows[i], next = rows[i + 1];
    const isCopy = !r.reader.includes("(") && next && next.reader.startsWith(r.reader + " (");
    for (const [p, txt] of Object.entries(r.words)) {
      if (isCopy && p in next.words) { if (next.words[p] !== txt) notes.copyMismatch.push(`${key}|${p} ${r.reader}: ${txt} / ${next.reader}: ${next.words[p]}`); continue; }
      if (isCopy) notes.copyExtras.push(`${key}|${p} ${r.reader}: ${txt}`);
      if (r.reader.includes("(")) add(own, r.reader, +p, txt); else add(shared, r.reader, +p, txt);
    }
  }
  for (const t of L.TRANSMITTERS) {
    const o = own.get(t), s = shared.get(L.readerOf(t));
    for (const p of new Set([...(o?.keys() ?? []), ...(s?.keys() ?? [])])) {
      const texts = o?.get(p) ?? s.get(p);
      const r0 = ref.get(`${key}|${p}`);
      if (r0 === undefined) continue;
      const alts = [...new Set(texts.flatMap(L.splitAlternatives).map(L.cleanTranslit))];
      for (const a of alts) {
        const rawDiff = a.toLowerCase() !== L.cleanTranslit(r0).toLowerCase();
        if (rawDiff && t === "5 ʿĀṣim (Ḥafṣ)") notes.rawHafs.push(`${key}|${p}`);
        if (L.normTranslit(a) === L.normTranslit(r0)) { if (rawDiff) notes.translitOnly.push(`${key}|${p} ${t}: ${a} = ${r0}`); continue; }
        const k = `${key}|${p}`;
        if (!taysir.has(k)) taysir.set(k, new Map());
        const tm = taysir.get(k);
        if (!tm.has(t)) tm.set(t, []);
        if (!tm.get(t).includes(a)) tm.get(t).push(a);
      }
    }
  }
}

// places in our numbering. A reading of one half of a word we keep as one (37:130 إِلْ يَاسِينَ is
// two words there) is joined with the other half's reading or reference.
const places = new Map();   // placeKey → { key, positions, readings: Map(norm → {translit, refT, transmitters:Set}) }
function placeFor(key, ours) {
  const pk = `${key}|${ours.join("+")}`;
  if (!places.has(pk)) places.set(pk, { pk, key, positions: ours, readings: new Map() });
  return places.get(pk);
}
{
  const byHalf = new Map();   // "key|ours" → { parts, perT: Map(t → Map(part → [alts])) , ccs: [ccpos by part] }
  for (const [k, tm] of taysir) {
    const [key, cp] = k.split("|"); const m = toOurs(key, +cp);
    const pk = `${key}|${m.ours.join("+")}`;
    if (m.parts === 1) {
      const pl = placeFor(key, m.ours), refT = ref.get(k);
      for (const [t, alts] of tm) for (const a of alts) {
        const nk = L.normTranslit(a);
        if (!pl.readings.has(nk)) pl.readings.set(nk, { translit: a, refT, transmitters: new Set() });
        pl.readings.get(nk).transmitters.add(t);
      }
      pl.refT = refT;
    } else {
      if (!byHalf.has(pk)) byHalf.set(pk, { key, ours: m.ours, parts: m.parts, ccs: [], perT: new Map() });
      const h = byHalf.get(pk); h.ccs[m.part] = +cp;
      for (const [t, alts] of tm) { if (!h.perT.has(t)) h.perT.set(t, new Map()); h.perT.get(t).set(m.part, alts); }
    }
  }
  for (const h of byHalf.values()) {
    const pl = placeFor(h.key, h.ours);
    const firstCc = [...ccMap].find(([k, v]) => k.startsWith(h.key + "|") && v.ours.join("+") === h.ours.join("+") && v.part === 0)[0].split("|")[1];
    const ccs = Array.from({ length: h.parts }, (_, i) => +firstCc + i);
    const refT = ccs.map((c) => ref.get(`${h.key}|${c}`)).join(" ");
    pl.refT = refT;
    for (const [t, parts] of h.perT) {
      let combos = [""];
      ccs.forEach((c, i) => { const alts = parts.get(i) ?? [ref.get(`${h.key}|${c}`)]; combos = combos.flatMap((x) => alts.map((a) => (x ? x + " " : "") + a)); });
      for (const a of combos) {
        const nk = L.normTranslit(a);
        if (!pl.readings.has(nk)) pl.readings.set(nk, { translit: a, refT, transmitters: new Set() });
        pl.readings.get(nk).transmitters.add(t);
      }
    }
  }
}

// ── step 2/3 input: each KFGQPC text paired with our words, labelled strictly ─
const kf = new Map();        // text id → Map("key|pos" → { arabic, label, detail })
const kfBlock = new Map();   // text id → Map("key|pos" → { theirs, oursCount, theirsCount })
const kfStats = {};
for (const T of L.TEXTS) {
  const th = L.loadKfgqpc(T);
  const m = new Map(), bm = new Map(), labels = {};
  let blockWords = 0;
  for (const [sura, a] of streams) {
    const { pairs, blocks } = L.alignStreams(a, th.get(sura) ?? []);
    for (const [o, t] of pairs) {
      const r = L.compareUnits(L.units(o.arabic, "ours"), L.units(t.arabic, T.enc), { inl: o.inl });
      labels[r.label] = (labels[r.label] ?? 0) + 1;
      m.set(`${o.key}|${o.pos}`, { arabic: t.arabic, label: r.label, detail: r.detail });
    }
    for (const b of blocks) {
      blockWords += b.ours.length;
      for (const o of b.ours) bm.set(`${o.key}|${o.pos}`, { theirs: b.theirs.map((w) => w.arabic).join(" "), oursCount: b.ours.length, theirsCount: b.theirs.length });
    }
  }
  kf.set(T.id, m); kfBlock.set(T.id, bm);
  kfStats[T.id] = { paired: m.size, blockWords, labels };
}
const textOf = new Map(L.TEXTS.map((T) => [T.taysir, T]));

// ── variant rows ────────────────────────────────────────────────────────────
// A row is one place and one reading. Readers sharing a reading share the row.
const variants = [];   // { place, translit, refT, readers: Map(t → {taysir, kfArabic, kfLabel, agrees}), conv, kfOnlyKey }
const AGREE = new Set(["same", "imala", "connected", "ishmam", "silah"]);
const convStats = { tried: 0, ok: 0, failed: 0, omitted: 0, identityBad: 0, failedList: [] };
for (const pl of places.values()) {
  const words0 = pl.positions.map((p) => ourWord(pl.key, p));
  pl.hafs = words0.map((w) => w?.arabic ?? "").join(" ");
  pl.word = pl.positions.length === 1 ? words0[0] : null;
  for (const rd of pl.readings.values()) {
    const v = { place: pl, translit: rd.translit, refT: rd.refT, readers: new Map(), conv: null };
    convStats.tried++;
    const inl = !!pl.word?.inl;
    const c = L.convertReading(pl.hafs, rd.refT, rd.translit, { inl });
    if (c?.omitted) { convStats.omitted++; v.omitted = true; }
    else if (c) {
      // the conversion must give back our word from the reference itself
      const id = L.convertReading(pl.hafs, rd.refT, rd.refT, { inl });
      if (id && L.compareUnits(L.units(pl.hafs, "ours"), L.units(id.arabic, "ours")).label === "same") { v.conv = c.arabic; v.joined = !!c.joined; convStats.ok++; }
      else { convStats.identityBad++; convStats.failed++; convStats.failedList.push(`${pl.key}:${pl.positions.join("+")} ${rd.refT} → ${rd.translit}`); }
    } else { convStats.failed++; convStats.failedList.push(`${pl.key}:${pl.positions.join("+")} ${rd.refT} → ${rd.translit}`); }
    const ownLabels = v.conv && pl.word ? L.compareUnits(L.units(pl.hafs, "ours"), L.units(v.conv, "ours"), { inl }).labels : [];
    for (const t of rd.transmitters) {
      const T = textOf.get(t);
      const r = { taysir: true, kfArabic: null, kfLabel: null, agrees: null };
      if (T && pl.word) {
        const k = `${pl.key}|${pl.word.pos}`, w = kf.get(T.id).get(k), b = kfBlock.get(T.id).get(k);
        if (w) {
          r.kfArabic = w.arabic; r.kfLabel = w.label;
          if (v.omitted) r.agrees = false;
          else if (v.conv && !ownLabels.length) r.agrees = null;   // the reading does not show in writing (a joining vowel)
          else if (w.label === "same") r.agrees = false;
          else if (v.conv) {
            // the KFGQPC word is this reading when it differs from the conversion only in
            // pronunciation, or in a hamza where the reading itself is not about a hamza (a
            // transmitter's general rule, as as-Sūsī's يَامُرۡكُمۡ for yaʾmurkum)
            const allowed = new Set(AGREE);
            if (!ownLabels.some((x) => x.startsWith("hamza"))) { allowed.add("hamza-added"); allowed.add("hamza-dropped"); }
            r.agrees = L.compareUnits(L.units(v.conv, "ours"), L.units(w.arabic, T.enc), { inl: pl.word.inl }).labels.every((x) => allowed.has(x));
          }
          else r.agrees = null;
        } else if (b) {
          r.kfArabic = b.theirs; r.kfLabel = "block";
          r.agrees = v.omitted ? b.theirsCount < b.oursCount : null;
        }
      }
      v.readers.set(t, r);
    }
    variants.push(v);
  }
}

// the transmitters at-Taysīr gives a reading at a place (any reading other than the reference)
const listedAt = new Set();
for (const v of variants) if (v.place.word) for (const t of v.readers.keys()) listedAt.add(`${t}|${v.place.key}|${v.place.word.pos}`);
const byWord = new Map();   // "key|pos" → [variant]
for (const v of variants) if (v.place.word) { const k = `${v.place.key}|${v.place.word.pos}`; if (!byWord.has(k)) byWord.set(k, []); byWord.get(k).push(v); }

// step 3: what a KFGQPC text shows that at-Taysīr does not list for that transmitter at that word.
// It joins a row whose reading it is (the same word in the strict notation), else makes its own.
const kfOnly = { joined: 0, rows: 0, readers: 0, byText: {} };
for (const T of L.TEXTS) {
  kfOnly.byText[T.id] = 0;
  for (const [k, w] of kf.get(T.id)) {
    if (w.label === "same") continue;
    if (listedAt.has(`${T.taysir}|${k}`)) continue;
    const [key, pos] = k.split("|"); const word = ourWord(key, +pos);
    kfOnly.readers++; kfOnly.byText[T.id]++;
    const wu = L.units(w.arabic, T.enc);
    const list = byWord.get(k) ?? [];
    let host = null;
    for (const v of list) {
      const cands = [];
      if (v.conv) cands.push(L.units(v.conv, "ours"));
      for (const [t2, r2] of v.readers) if (r2.kfArabic && r2.kfLabel !== "block" && (r2.agrees !== false || !v.translit)) cands.push(L.units(r2.kfArabic, textOf.get(t2).enc));
      if (cands.some((cu) => L.compareUnits(cu, wu, { inl: word.inl }).label === "same")) { host = v; break; }
    }
    if (host) { if (host.translit) kfOnly.joined++; }
    else {
      const pk = `${key}|${pos}`;
      if (!places.has(pk)) places.set(pk, { pk, key, positions: [+pos], readings: new Map(), hafs: word.arabic, word, refT: ref.get(`${key}|${pos}`) ?? null });
      host = { place: places.get(pk), translit: null, refT: null, readers: new Map(), conv: null, kfLabel: w.label, kfDetail: w.detail };
      variants.push(host); kfOnly.rows++;
      if (!byWord.has(k)) byWord.set(k, []);
      byWord.get(k).push(host);
    }
    host.readers.set(T.taysir, { taysir: false, kfArabic: w.arabic, kfLabel: w.label, agrees: true });
  }
}

// ── Arabic, kind, source, checked for every row ─────────────────────────────
const PREFER = ["qaloon", "shouba", "doori", "bazzi", "qumbul", "soosi", "warsh", "hafs"];
for (const v of variants) {
  const pl = v.place;
  // the Arabic: a KFGQPC word of a reader of this row that agrees with the reading, as printed
  const cands = [];
  for (const [t, r] of v.readers) {
    if (!r.kfArabic || r.kfLabel === "block" || r.agrees === false) continue;
    const T = textOf.get(t);
    const exact = v.conv ? L.compareUnits(L.units(v.conv, "ours"), L.units(r.kfArabic, T.enc)).label === "same" : false;
    cands.push({ T, arabic: r.kfArabic, exact });
  }
  cands.sort((a, b) => (b.exact - a.exact) || (PREFER.indexOf(a.T.id) - PREFER.indexOf(b.T.id)));
  if (cands.length) { v.arabic = cands[0].arabic; v.arabicSource = `kfgqpc:${cands[0].T.id}`; v.arabicEnc = cands[0].T.enc; }
  else if (v.conv) { v.arabic = v.conv; v.arabicSource = "converted"; v.arabicEnc = "ours"; }
  else { v.arabic = null; v.arabicSource = v.omitted ? "omitted" : null; v.arabicEnc = null; }
  // the kind: from at-Taysīr's reading where there is one (made into Arabic, else read from the
  // transliteration), otherwise from the KFGQPC word
  if (v.translit) {
    if (v.omitted) { v.kind = "letters"; v.detail = "word not read"; }
    else if (v.conv && pl.word) { const r = L.compareUnits(L.units(pl.hafs, "ours"), L.units(v.conv, "ours"), { inl: pl.word.inl }); v.kind = r.label; v.detail = r.detail; }
    else { v.kind = L.kindFromTranslit(v.refT, v.translit); v.detail = "from the transliteration"; }
    if (v.kind === "same" && v.joined) { v.kind = "connected"; v.detail = "a letter's name merged into the next word"; }
    if (v.kind === "same") {   // the Arabic shows no difference: the transliteration's own reading of it
      const k2 = L.kindFromTranslit(v.refT, v.translit);
      v.kind = k2 === "same" ? "vowels" : k2; v.detail = (v.detail ? v.detail + "; " : "") + "seen only in the transliteration";
    }
  } else { v.kind = v.kfLabel; v.detail = v.kfDetail; }
  const rs = [...v.readers.values()];
  const anyT = rs.some((r) => r.taysir), anyK = rs.some((r) => (r.taysir ? r.agrees === true : true));
  v.source = anyT && anyK ? "both" : anyT ? "taysir" : "kfgqpc";
  v.checked = rs.some((r) => r.taysir && r.agrees === true) ? "two-sources" : "one-source";
}

// ── step 4: the effect, by lookup in our own corpus ─────────────────────────
// The reading's word as written (letters and vowels; notation and pronunciation signs set aside) is
// searched among all our words, then its stem (the Ḥafṣ word's own prefix and suffix segments set
// aside) among all our stems. Nothing is judged; what is found is reported.
const wordIdx = new Map(), stemIdx = new Map();
for (const ws of words.values()) for (const w of ws) {
  if (w.inl) continue;                                   // the disjoined letters are not words to match
  const u = L.units(w.arabic, "ours"), lk = L.unitLetters(u);
  if (!wordIdx.has(lk)) wordIdx.set(lk, []);
  wordIdx.get(lk).push({ w, u });
  for (const s of w.segs) if (s.type === "STEM") {
    const su = L.units(s.form, "ours"), sk = L.unitLetters(su);
    if (!stemIdx.has(sk)) stemIdx.set(sk, []);
    stemIdx.get(sk).push({ w, s, u: su });
  }
}
const FOUND = new Set(["same", "imala", "ishmam"]);
// Same lemma: equal lemma, or (a pronoun or particle our corpus gives no lemma or root) the same
// part of speech without lemma or root. Other lemma: same root; or no root on either side. Else
// other root. A word found as written can be a homograph: the lookup does not read context.
const stemPos = (w) => w.segs.find((s) => s.type === "STEM")?.pos ?? null;
function judge(hafsW, hits) {
  const lemmas = hits.map((h) => ({ lemma: h.lemma, lemmaBw: h.lemmaBw, root: h.root, at: h.at, pos: h.pos }));
  const hp = stemPos(hafsW);
  const same = lemmas.find((x) => (x.lemmaBw && x.lemmaBw === hafsW.lemmaBw) || (!x.lemmaBw && !hafsW.lemmaBw && !x.root && !hafsW.root && x.pos === hp));
  if (same) return { effect: "same-lemma", lemma: same.lemma, root: same.root, at: same.at };
  const sr = lemmas.find((x) => (x.root && x.root === hafsW.root) || (!x.root && !hafsW.root));
  if (sr) return { effect: "other-lemma", lemma: sr.lemma, root: sr.root, at: sr.at };
  const counts = new Map(); for (const x of lemmas) counts.set(x.lemmaBw ?? x.root ?? "-", (counts.get(x.lemmaBw ?? x.root ?? "-") ?? 0) + 1);
  const top = lemmas.find((x) => (x.lemmaBw ?? x.root ?? "-") === [...counts].sort((a, b) => b[1] - a[1])[0][0]);
  return { effect: "other-root", lemma: top.lemma, root: top.root, at: top.at };
}
const effStats = {};
for (const v of variants) {
  const pl = v.place, hw = pl.word;
  if (PRONUNCIATION.has(v.kind)) { v.effect = "same-lemma"; v.effLemma = hw?.lemma ?? null; v.effRoot = hw?.root ?? null; v.effReason = "pronunciation only"; }
  else if (!v.arabic || !hw) { v.effect = "undecided"; v.effReason = !hw ? "not one of our words" : v.omitted ? "word not read" : "no Arabic"; }
  else {
    const vu = L.units(v.arabic, v.arabicEnc);
    const hits = (wordIdx.get(L.unitLetters(vu)) ?? [])
      .filter((h) => !(h.w.key === pl.key && h.w.pos === hw.pos) && FOUND.has(L.compareUnits(h.u, vu, { inl: hw.inl, firstShadda: false }).label))
      .map((h) => ({ lemma: h.w.lemma, lemmaBw: h.w.lemmaBw, root: h.w.root, pos: stemPos(h.w), at: `word ${h.w.key}:${h.w.pos}` }));
    let res = hits.length ? judge(hw, hits) : null;
    if (!res) {
      // the stem: set aside the Ḥafṣ word's own prefix and suffix segments
      const pre = L.units(hw.segs.filter((s) => s.type === "PREFIX").map((s) => s.form).join(""), "ours");
      const suf = L.units(hw.segs.filter((s) => s.type === "SUFFIX").map((s) => s.form).join(""), "ours");
      const vl = L.unitLetters(vu), pl0 = L.unitLetters(pre), sl = L.unitLetters(suf);
      if ((pre.length || suf.length) && vu.length > pre.length + suf.length && vl.startsWith(pl0) && vl.endsWith(sl)) {
        const st = vu.slice(pre.length, vu.length - suf.length);
        const sh = (stemIdx.get(L.unitLetters(st)) ?? [])
          .filter((h) => !(h.w.key === pl.key && h.w.pos === hw.pos) && FOUND.has(L.compareUnits(h.u, st, { firstShadda: false }).label))
          .map((h) => ({ lemma: h.s.lemma, lemmaBw: h.s.lemmaBw, root: h.s.root, pos: h.s.pos, at: `stem ${h.w.key}:${h.w.pos}` }));
        if (sh.length) res = judge(hw, sh);
      }
    }
    if (res) { v.effect = res.effect; v.effLemma = res.lemma; v.effRoot = res.root; v.effReason = res.at; }
    else { v.effect = "undecided"; v.effReason = "not found"; }
  }
  // what the lookup alone found: kept as it is, never overwritten by a rule
  v.lkEffect = v.effect; v.lkLemma = v.effLemma ?? null; v.lkRoot = v.effRoot ?? null; v.lkReason = v.effReason ?? null;
  v.effectBy = v.effReason === "pronunciation only" ? "pronunciation" : v.effect === "undecided" ? null : "lookup";
}

// ── step 4b: the narrow rule for a dropped hamza (approved by the maintainer) ─
// Only for a row the lookup found nothing for, of kind hamza-dropped, that at-Taysīr lists for no
// transmitter (source kfgqpc):
//   A  every reader of the row is Warsh and/or as-Sūsī: the general softening of that transmission.
//   B  other readers too: only where the dropped hamza is where two hamzas meet, inside the word
//      (ءَأَ…) or as the word's first letter right after a word of the same āyah that ends in a hamza.
// Never: a row at-Taysīr lists (taysir, both), a hamza-added row.
// Collision guard: the reading's stem by letters only (vowels set aside, the softened hamza as the
// letter it became) against every stem of our corpus; matching a stem of another root and none of
// the Ḥafṣ word's own root holds the rule back.
const NO_RULES = process.argv.includes("--no-rules");
const SOFTENERS = new Set(["1 Nāfiʿ (Warš)", "3 Abū ʿAmr (as-Sūsī)"]);
const ruleStats = { A: 0, B: 0, heldA: 0, heldB: 0, notMeeting: 0, held: [] };
function twoHamzasMeet(hw, dropAt) {
  const a = L.units(hw.arabic, "ours");
  for (const i of dropAt) {
    if (a[i - 1]?.c === "ء" || a[i + 1]?.c === "ء") return "inside the word";
    if ((a[i - 1]?.seat && a[i - 2]?.c === "ء") || (a[i + 1]?.seat && a[i + 2]?.c === "ء")) return "inside the word";
    const initial = a.slice(0, i).every((u) => u.seat);
    if (initial && hw.pos > 1) {
      const prev = ourWord(hw.key, hw.pos - 1), pu = prev ? L.units(prev.arabic, "ours") : [];
      if (pu[pu.length - 1]?.c === "ء") return `after ${hw.key}:${hw.pos - 1}, which ends in a hamza`;
    }
  }
  return null;
}
function collision(v) {
  const hw = v.place.word, vu = L.units(v.arabic, v.arabicEnc);
  const pre = L.unitLetters(L.units(hw.segs.filter((s) => s.type === "PREFIX").map((s) => s.form).join(""), "ours"));
  const suf = L.unitLetters(L.units(hw.segs.filter((s) => s.type === "SUFFIX").map((s) => s.form).join(""), "ours"));
  let st = L.unitLetters(vu);
  if (pre && st.startsWith(pre) && st.length > pre.length + suf.length) st = st.slice(pre.length);
  if (suf && st.endsWith(suf) && st.length > suf.length) st = st.slice(0, st.length - suf.length);
  const hits = stemIdx.get(st) ?? [];
  if (hits.some((h) => h.s.root && h.s.root === hw.root)) return null;
  const other = hits.find((h) => h.s.root && h.s.root !== hw.root);
  return other ? { root: other.s.root, at: `${other.w.key}:${other.w.pos}`, stem: st } : null;
}
for (const v of variants) {
  if (v.lkEffect !== "undecided" || v.lkReason !== "not found" || v.kind !== "hamza-dropped" || v.source !== "kfgqpc" || !v.place.word) continue;
  const readers = [...v.readers.keys()];
  let rule = null, why = null;
  if (readers.every((t) => SOFTENERS.has(t))) { rule = "A"; why = `rule A: general softening of the hamza in ${readers.map((t) => t.replace(/^.*\((.*)\)$/, "$1")).join(" and ")}`; }
  else {
    const dropAt = L.compareUnits(L.units(v.place.hafs, "ours"), L.units(v.arabic, v.arabicEnc)).dropAt;
    const meet = twoHamzasMeet(v.place.word, dropAt);
    if (meet) { rule = "B"; why = `rule B: two hamzas meet (${meet})`; } else ruleStats.notMeeting++;
  }
  if (!rule) continue;
  const col = collision(v);
  if (col) {
    ruleStats["held" + rule]++;
    ruleStats.held.push(`${v.place.key}:${v.place.word.pos} ${v.place.hafs} → ${v.arabic} [${rule}] stem ${col.stem} = root ${col.root} at ${col.at}`);
    v.ruleHeld = `collision with ${col.root} at ${col.at} (rule ${rule} held back)`;
    if (!NO_RULES) v.effReason = v.ruleHeld;
    continue;
  }
  ruleStats[rule]++;
  v.ruleEffect = { effect: "same-lemma", reason: why };
  if (!NO_RULES) { v.effect = "same-lemma"; v.effLemma = v.place.word.lemma; v.effRoot = v.place.word.root; v.effReason = why; v.effectBy = "rule"; }
}
for (const v of variants) effStats[v.effect] = (effStats[v.effect] ?? 0) + 1;

// ── write ───────────────────────────────────────────────────────────────────
// A row's stable key, for decisions that must outlive rebuilds (row ids change): at-Taysīr's
// transliteration where the row has one, else the KFGQPC word in the strict notation.
for (const v of variants) {
  v.key = v.translit ? "t:" + L.normTranslit(v.translit)
    : "a:" + (v.arabic ? L.unitKey(L.units(v.arabic, v.arabicEnc)) : "-");
}
// Decisions live in their own file, which no script deletes or clears (qiraat-compare.mjs deletes
// the test database). Created here when missing; read, never written to by this script.
const DECISIONS = "sources/qiraat-decisions.db";
{
  const d = new DatabaseSync(DECISIONS);
  d.exec(`CREATE TABLE IF NOT EXISTS decision (
    verse_key TEXT NOT NULL,          -- '9:37'
    our_positions TEXT NOT NULL,      -- '26' (or '21+22')
    variant_key TEXT NOT NULL,        -- reading_variant.variant_key / reading_review.variant_key
    decision TEXT,                    -- free text, or one of: real | look-alike | trivial | unsure
    note TEXT,
    decided_at TEXT DEFAULT (datetime('now')),
    PRIMARY KEY (verse_key, our_positions, variant_key))`);
  d.close();
}
const decisions = new Map();
{
  const d = new DatabaseSync(DECISIONS, { readOnly: true });
  for (const r of d.prepare("SELECT * FROM decision").all()) decisions.set(`${r.verse_key}|${r.our_positions}|${r.variant_key}`, r);
  d.close();
}
const decisionOf = (v) => decisions.get(`${v.place.key}|${v.place.positions.join("+")}|${v.key}`) ?? null;

test.exec(`DROP TABLE IF EXISTS reading_review;
  DROP TABLE IF EXISTS reading_variant_reader; DROP TABLE IF EXISTS reading_variant;
  CREATE TABLE reading_variant (
    id INTEGER PRIMARY KEY,
    verse_key TEXT NOT NULL,
    our_position INTEGER,            -- our word number; null where the reading spans two of our words
    our_positions TEXT NOT NULL,     -- '21+22' for such a stretch, else the same number
    variant_key TEXT NOT NULL,       -- stable key of the reading at the place (for decisions)
    hafs_arabic TEXT, hafs_lemma TEXT, hafs_root TEXT,
    reference_translit TEXT,         -- at-Taysīr's reference (Ḥafṣ) for the place
    variant_translit TEXT,           -- at-Taysīr's reading; null for a KFGQPC-only row
    variant_arabic TEXT,
    arabic_source TEXT,              -- 'kfgqpc:<text>' (as printed) | 'converted' | 'omitted' | null
    source TEXT NOT NULL,            -- 'taysir' | 'kfgqpc' | 'both'
    kind TEXT NOT NULL,              -- letters | vowels | alif | hamza-added | hamza-dropped | silah | imala | connected | ishmam
    detail TEXT,                     -- what differs, as the comparison found it
    effect TEXT NOT NULL,            -- same-lemma | other-lemma | other-root | undecided
    effect_lemma TEXT, effect_root TEXT,
    effect_reason TEXT,              -- where the word was found ('word 114:2', 'stem 3:45'), the rule, or why not
    effect_by TEXT,                  -- 'lookup' | 'rule' | 'pronunciation' | null (undecided)
    lookup_effect TEXT NOT NULL,     -- what the lookup alone found; never changed by a rule
    lookup_lemma TEXT, lookup_root TEXT, lookup_reason TEXT,
    checked TEXT NOT NULL,           -- 'two-sources' | 'one-source'
    decision TEXT, decision_note TEXT   -- copied from sources/qiraat-decisions.db at build time
  );
  CREATE TABLE reading_variant_reader (
    variant_id INTEGER NOT NULL REFERENCES reading_variant(id),
    transmitter TEXT NOT NULL,       -- one of the fourteen, e.g. '1 Nāfiʿ (Warš)'
    reader TEXT NOT NULL,            -- e.g. '1 Nāfiʿ'
    taysir INTEGER NOT NULL,         -- 1: at-Taysīr gives this reading for this transmitter here
    kfgqpc_arabic TEXT,              -- the transmitter's KFGQPC word here, as printed (null: no text)
    kfgqpc_label TEXT,               -- that word against ours: same | block | a kind
    kfgqpc_agrees INTEGER            -- 1 / 0: the KFGQPC word is this reading; null: not known
  );
  CREATE INDEX reading_variant_place ON reading_variant (verse_key, our_position);
  CREATE INDEX reading_variant_reader_v ON reading_variant_reader (variant_id);
  CREATE INDEX reading_variant_reader_t ON reading_variant_reader (transmitter);`);
const insV = test.prepare("INSERT INTO reading_variant VALUES (" + Array(27).fill("?").join(",") + ")");
const insR = test.prepare("INSERT INTO reading_variant_reader VALUES (?,?,?,?,?,?,?)");
const vk = (k) => k.split(":").map(Number);
variants.sort((a, b) => { const [s1, a1] = vk(a.place.key), [s2, a2] = vk(b.place.key); return s1 - s2 || a1 - a2 || a.place.positions[0] - b.place.positions[0] || (a.translit ? 0 : 1) - (b.translit ? 0 : 1); });
test.exec("BEGIN");
variants.forEach((v, i) => {
  v.id = i + 1;
  const pl = v.place, dc = decisionOf(v);
  insV.run(v.id, pl.key, pl.word ? pl.word.pos : null, pl.positions.join("+"), v.key, pl.hafs, pl.word?.lemma ?? null, pl.word?.root ?? null,
    pl.refT ?? null, v.translit, v.arabic, v.arabicSource, v.source, v.kind, v.detail ?? null, v.effect, v.effLemma ?? null, v.effRoot ?? null, v.effReason ?? null,
    v.effectBy, v.lkEffect, v.lkLemma, v.lkRoot, v.lkReason, v.checked, dc?.decision ?? null, dc?.note ?? null);
  for (const [t, r] of [...v.readers].sort((a, b) => L.TRANSMITTERS.indexOf(a[0]) - L.TRANSMITTERS.indexOf(b[0])))
    insR.run(v.id, t, L.readerOf(t), r.taysir ? 1 : 0, r.kfArabic, r.kfLabel, r.agrees === null ? null : r.agrees ? 1 : 0);
});
test.exec("COMMIT");

// ── the review list: every row that still needs a person ────────────────────
// effect other-root or other-lemma, and undecided rows of the real kinds. Sorted by effect, then place.
const REAL = new Set(["letters", "vowels", "alif", "hamza-added", "hamza-dropped"]);
const EFF_ORDER = { "other-root": 0, "other-lemma": 1, undecided: 2 };
const shortName = (t) => { const m = t.match(/\((.*)\)$/)[1]; return m === "ad-Dūrī" ? (t.includes("Kisāʾī") ? "ad-Dūrī (al-Kisāʾī)" : "ad-Dūrī (Abū ʿAmr)") : m; };
const review = variants.filter((v) => v.effect === "other-root" || v.effect === "other-lemma" || (v.effect === "undecided" && REAL.has(v.kind)))
  .sort((a, b) => EFF_ORDER[a.effect] - EFF_ORDER[b.effect] || a.id - b.id);
test.exec(`CREATE TABLE reading_review (
    n INTEGER PRIMARY KEY,           -- the sort order: effect (other-root, other-lemma, undecided), then place
    place TEXT,                      -- sūrah:āyah:word
    hafs_word TEXT, hafs_lemma TEXT, hafs_root TEXT,
    variant_arabic TEXT, variant_translit TEXT,
    kind TEXT,
    readers TEXT,                    -- who reads it, short names
    source TEXT,
    effect TEXT,
    found_lemma TEXT, found_root TEXT,
    found_at_or_reason TEXT,
    decision TEXT, note TEXT, decided_at TEXT,   -- from sources/qiraat-decisions.db (edit them there)
    verse_key TEXT, our_positions TEXT, variant_key TEXT,   -- the key a decision is recorded under
    variant_id INTEGER               -- reading_variant.id in this build
  )`);
const insRev = test.prepare("INSERT INTO reading_review VALUES (" + Array(21).fill("?").join(",") + ")");
const reviewRows = review.map((v, i) => {
  const pl = v.place, dc = decisionOf(v);
  const readers = [...v.readers.keys()].sort((x, y) => L.TRANSMITTERS.indexOf(x) - L.TRANSMITTERS.indexOf(y)).map(shortName).join(", ");
  return [i + 1, `${pl.key}:${pl.positions.join("+")}`, pl.hafs, pl.word?.lemma ?? null, pl.word?.root ?? null, v.arabic, v.translit, v.kind, readers, v.source,
    v.effect, v.effLemma ?? null, v.effRoot ?? null, v.effReason ?? null, dc?.decision ?? null, dc?.note ?? null, dc?.decided_at ?? null,
    pl.key, pl.positions.join("+"), v.key, v.id];
});
test.exec("BEGIN"); for (const r of reviewRows) insRev.run(...r); test.exec("COMMIT");
// decisions whose reading no longer exists after this build: reported, never deleted
const liveKeys = new Set(variants.map((v) => `${v.place.key}|${v.place.positions.join("+")}|${v.key}`));
const orphans = [...decisions.entries()].filter(([k]) => !liveKeys.has(k));
// the CSV, only on request
if (process.argv.includes("--csv")) {
  const q = (x) => (x === null || x === undefined ? "" : /[",\r\n]/.test(String(x)) ? `"${String(x).replace(/"/g, '""')}"` : String(x));
  const head = ["place", "Ḥafṣ word", "Ḥafṣ lemma", "Ḥafṣ root", "variant (Arabic)", "variant (transliteration)", "kind", "who reads it", "source", "effect", "found lemma", "found root", "found at / reason", "decision"];
  const lines = [head.join(",")].concat(reviewRows.map((r) => [...r.slice(1, 14), r[14] ?? ""].map(q).join(",")));
  writeFileSync("sources/qiraat-review.csv", "﻿" + lines.join("\r\n") + "\r\n", "utf8");
}

// ── step 5: report ──────────────────────────────────────────────────────────
const count = (xs, f) => { const m = {}; for (const x of xs) { const k = f(x); m[k] = (m[k] ?? 0) + 1; } return m; };
const show = (o) => Object.entries(o).sort((a, b) => b[1] - a[1]).map(([k, v]) => `${k} ${n(v)}`).join(", ");
console.log(`reading_variant: ${n(variants.length)} rows; reading_variant_reader: ${n(variants.reduce((s, v) => s + v.readers.size, 0))} rows`);
console.log(`  by source: ${show(count(variants, (v) => v.source))}`);
console.log(`  by kind: ${show(count(variants, (v) => v.kind))}`);
console.log(`  by effect (${NO_RULES ? "--no-rules: lookup only" : "with the rule"}): ${show(count(variants, (v) => v.effect))}`);
console.log(`    lookup only (--no-rules): ${show(count(variants, (v) => v.lkEffect))}`);
console.log(`    with the rule:            ${show(count(variants, (v) => (v.ruleEffect ? v.ruleEffect.effect : v.lkEffect)))}`);
console.log(`    rule A decided ${ruleStats.A}, rule B decided ${ruleStats.B}; held back by the collision guard: ${ruleStats.heldA + ruleStats.heldB} (A ${ruleStats.heldA}, B ${ruleStats.heldB}); KFGQPC-only hamza-dropped rows of other readers where no two hamzas meet (left undecided): ${ruleStats.notMeeting}`);
for (const h of ruleStats.held.slice(0, 15)) console.log(`      held: ${h}`);
console.log(`  effect_by: ${show(count(variants, (v) => v.effectBy ?? "null"))}`);
console.log(`\nreading_review: ${n(reviewRows.length)} rows (${show(count(review, (v) => v.effect))})`);
console.log(`  by kind: ${show(count(review, (v) => v.kind))}`);
console.log(`  by effect and kind: ${show(count(review, (v) => `${v.effect}/${v.kind}`))}`);
console.log(`  decisions in ${DECISIONS}: ${decisions.size}; shown on ${reviewRows.filter((r) => r[14] !== null).length} review rows; ${orphans.length} whose reading no longer exists${orphans.length ? ":" : ""}`);
for (const [k, d] of orphans) console.log(`    no longer a reading: ${k} → ${d.decision ?? ""} ${d.note ?? ""}`);
if (process.argv.includes("--csv")) console.log(`  written: sources/qiraat-review.csv (${reviewRows.length} rows, UTF-8 with BOM)`);
console.log(`  by checked: ${show(count(variants, (v) => v.checked))}`);
console.log(`  arabic_source: ${show(count(variants, (v) => (v.arabicSource ?? "none").replace(/:.*/, ":*")))}`);
console.log(`  at-Taysīr rows by kind: ${show(count(variants.filter((v) => v.translit), (v) => v.kind))}`);
console.log(`  KFGQPC-only rows by kind: ${show(count(variants.filter((v) => !v.translit), (v) => v.kind))}`);
console.log("\nby transmitter (rows read; of them at-Taysīr / KFGQPC-only; Arabic converted / none):");
for (const t of L.TRANSMITTERS) {
  const vs = variants.filter((v) => v.readers.has(t));
  const tay = vs.filter((v) => v.readers.get(t).taysir).length;
  const conv = vs.filter((v) => v.arabicSource === "converted").length, none = vs.filter((v) => !v.arabic).length;
  console.log(`  ${t.padEnd(26)} ${String(vs.length).padStart(6)}   ${String(tay).padStart(5)} / ${String(vs.length - tay).padStart(5)}   ${String(conv).padStart(4)} / ${String(none).padStart(3)}`);
}
console.log(`\nat-Taysīr: ${n(taysir.size)} words with a reading other than the reference; ${n(variants.filter((v) => v.translit).length)} reading rows`);
console.log(`  copy rows: ${notes.copyExtras.length} words found only in a reader's copy row (${notes.copyExtras.join("; ")}); ${notes.copyMismatch.length} copies that differ from the transmitter's row (${notes.copyMismatch.join("; ")})`);
console.log(`  ${notes.translitOnly.length} readings differ from the reference only in transliteration (īy = iyy, case, stray marks), not counted: ${notes.translitOnly.slice(0, 8).join("; ")}${notes.translitOnly.length > 8 ? " …" : ""}`);
console.log(`  conversion to Arabic: ${n(convStats.ok)} of ${n(convStats.tried)} readings made from the Ḥafṣ word (${convStats.failed} could not be lined up, ${convStats.omitted} word not read)`);
for (const f of convStats.failedList.slice(0, process.argv.includes("--all") ? 1e6 : 12)) console.log(`    not converted: ${f}`);
const agr = { yes: 0, no: 0, unknown: 0 }, disagree = [];
for (const v of variants) for (const [t, r] of v.readers) if (r.taysir && r.kfArabic) { if (r.agrees === true) agr.yes++; else if (r.agrees === false) { agr.no++; disagree.push(`${v.place.key}:${v.place.positions.join("+")} ${t}: ${v.translit} | ${r.kfArabic} (${r.kfLabel})`); } else agr.unknown++; }
console.log(`  at-Taysīr reading vs the transmitter's KFGQPC word: agrees ${n(agr.yes)}, differs ${n(agr.no)}, not known ${n(agr.unknown)}`);
for (const d of disagree.slice(0, 15)) console.log(`    ${d}`);
console.log(`\nKFGQPC: ${n(kfOnly.readers)} transmitter-words where a text differs from ours and at-Taysīr lists nothing for that transmitter; ${n(kfOnly.joined)} joined an at-Taysīr row, ${n(kfOnly.rows)} new rows (${Object.entries(kfOnly.byText).map(([k, v]) => `${k} ${n(v)}`).join(", ")})`);
for (const [id, s] of Object.entries(kfStats)) console.log(`  ${id.padEnd(7)} paired ${n(s.paired)}, in unpaired blocks ${s.blockWords}; ${show(s.labels)}`);
console.log(`  Ḥafṣ control (KFGQPC Ḥafṣ against ours): ${n(variants.filter((v) => !v.translit && v.readers.has("5 ʿĀṣim (Ḥafṣ)")).length)} KFGQPC-only rows`);
const und = variants.filter((v) => v.effect === "undecided");
console.log(`\nundecided: ${n(und.length)} (${show(count(und, (v) => v.effReason))}); 20 samples:`);
for (let i = 0; i < 20 && und.length; i++) {
  const v = und[Math.floor(i * und.length / 20)];
  console.log(`  ${v.place.key}:${v.place.positions.join("+")} ${v.place.hafs} → ${v.arabic ?? "-"} (${v.translit ?? "kfgqpc"}; ${v.kind}; ${[...v.readers.keys()].map((t) => t.replace(/^\d /, "")).join(", ")})`);
}
if (L.unmapped.size) console.log(`\nUNMAPPED characters: ${[...L.unmapped].map(([c, k]) => `U+${c.codePointAt(0).toString(16).toUpperCase()}×${k}`).join(", ")}`);
else console.log("\nunmapped characters: none");

// ── assertions ──────────────────────────────────────────────────────────────
const readersOf = (key, pos, pred = () => true) => {
  const s = new Map();
  for (const v of variants) if (v.place.key === key && v.place.word?.pos === pos && pred(v)) for (const [t, r] of v.readers) s.set(t, (s.get(t) ?? []).concat([{ v, r }]));
  return s;
};
const results = [];
const assert = (name, ok, why = "") => { results.push(ok); console.log(`${ok ? "PASS" : "FAIL"}  ${name}${why ? `  (${why})` : ""}`); };
console.log("\nassertions:");
{
  const v14 = variants.filter((v) => v.place.key === "1:4" && v.place.word?.pos === 1 && v.translit);
  const want = ["1 Nāfiʿ (Qālūn)", "1 Nāfiʿ (Warš)", "2 Ibn Kaṯīr (al-Bazzī)", "2 Ibn Kaṯīr (Qunbul)", "3 Abū ʿAmr (ad-Dūrī)", "3 Abū ʿAmr (as-Sūsī)",
    "4 Ibn ʿĀmir (Hišām)", "4 Ibn ʿĀmir (Ibn Ḏakwān)", "6 Ḥamza (Ḫallād)", "6 Ḥamza (Ḫalaf)"];
  const one = v14.find((v) => want.every((t) => v.readers.get(t)?.taysir));
  const extra = one ? [...one.readers.keys()].filter((t) => /ʿĀṣim|Kisāʾī/.test(t)) : [];
  assert("1:4 word 1: one reading for Nāfiʿ, Ibn Kaṯīr, Abū ʿAmr, Ibn ʿĀmir, Ḥamza (both transmitters each), not ʿĀṣim or al-Kisāʾī",
    !!one && !extra.length, one ? `${one.translit} → ${one.arabic}; effect ${one.effect} (${one.effReason})` : "no such row");
}
for (const [key, pos] of [["2:10", 12], ["12:110", 11]]) {
  const want = { warsh: "1 Nāfiʿ (Warš)", qaloon: "1 Nāfiʿ (Qālūn)", bazzi: "2 Ibn Kaṯīr (al-Bazzī)", qumbul: "2 Ibn Kaṯīr (Qunbul)", doori: "3 Abū ʿAmr (ad-Dūrī)", soosi: "3 Abū ʿAmr (as-Sūsī)" };
  const rs = readersOf(key, pos, (v) => !!v.translit);
  const bad = Object.values(want).filter((t) => !(rs.get(t) ?? []).some((x) => x.r.taysir && x.r.agrees === true));
  assert(`${key} word ${pos}: at-Taysīr variant for Warsh, Qālūn, al-Bazzī, Qunbul, ad-Dūrī, as-Sūsī, each confirmed by its KFGQPC text`, !bad.length, bad.length ? `missing or unconfirmed: ${bad.join(", ")}` : "");
}
{
  const nb = [];
  for (const ws of words.values()) for (const w of ws) if (w.rootBw === "nbA" && w.lemmaBw === "n~abiY~") nb.push(w);
  const has = (t) => nb.filter((w) => variants.some((v) => v.place.key === w.key && v.place.word?.pos === w.pos && v.kind === "hamza-added" && v.readers.has(t))).length;
  const wa = has("1 Nāfiʿ (Warš)"), qa = has("1 Nāfiʿ (Qālūn)");
  assert("root nbA, lemma n~abiY~: all 75 words have a hamza-added variant for Warsh, Qālūn at 73", nb.length === 75 && wa === 75 && qa === 73, `${nb.length} words; Warsh ${wa}, Qālūn ${qa}`);
  if (qa !== 73) {
    const missing = nb.filter((w) => !variants.some((v) => v.place.key === w.key && v.place.word?.pos === w.pos && v.kind === "hamza-added" && v.readers.has("1 Nāfiʿ (Qālūn)")));
    console.log(`        Qālūn without it: ${missing.map((w) => `${w.key}:${w.pos} ${w.arabic} [kfgqpc ${kf.get("qaloon").get(`${w.key}|${w.pos}`)?.arabic ?? "-"}]`).join("; ")}`);
  }
}
{
  const rs = readersOf("6:153", 3, (v) => /^s/.test(L.normTranslit(v.translit ?? "")) || /س/.test(v.arabic ?? ""));
  const q = rs.has("2 Ibn Kaṯīr (Qunbul)"), b = rs.has("2 Ibn Kaṯīr (al-Bazzī)");
  assert("6:153 word 3: the sīn reading is Qunbul's and not al-Bazzī's", q && !b, `Qunbul ${q}, al-Bazzī ${b}`);
}
{
  const H = "5 ʿĀṣim (Ḥafṣ)";
  const raw = [...new Set(notes.rawHafs)].sort();
  const wantRaw = ["19:70|8", "30:54|10", "30:54|17", "30:54|5", "52:37|7"];
  assert("Ḥafṣ: at-Taysīr gives Ḥafṣ a reading other than the reference text only at 30:54 (three words), 52:37 and 19:70",
    JSON.stringify(raw) === JSON.stringify(wantRaw), raw.join(", "));
  const rows = variants.filter((v) => v.readers.get(H)?.taysir).map((v) => `${v.place.key}:${v.place.positions.join("+")}`).sort();
  const wantRows = ["30:54:10", "30:54:17", "30:54:5", "52:37:7"];
  assert("Ḥafṣ: as variant rows, 30:54 (three words) and 52:37; 19:70's ṣilīyan is the reference ṣiliyyan in another spelling",
    JSON.stringify(rows) === JSON.stringify(wantRows), rows.join(", "));
}
{
  const rs = readersOf("2:185", 35, (v) => !!v.translit);
  assert("2:185 word 35: no at-Taysīr variant", rs.size === 0, rs.size ? [...rs.keys()].join(", ") : "");
}
// the rule for dropped hamzas (checked on what the rule would decide, whether or not --no-rules is set)
{
  const at = (key, pos) => variants.filter((v) => v.place.key === key && v.place.word?.pos === pos);
  const byRule = (v) => !!v.ruleEffect;
  for (const [key, pos] of [["70:1", 1], ["19:74", 9], ["2:62", 7], ["90:20", 3], ["104:8", 3], ["9:30", 14], ["9:37", 2]]) {
    const vs = at(key, pos), listed = vs.filter((v) => v.kind === "hamza-dropped" && v.source !== "kfgqpc");
    const ruled = vs.filter(byRule);
    assert(`${key} word ${pos}: hamza-dropped listed by at-Taysīr, not decided by rule`, listed.length > 0 && !ruled.length,
      `${listed.length} listed rows (${listed.map((v) => `${v.translit} ${v.effect}`).join("; ")})${ruled.length ? `; by rule: ${ruled.map((v) => `${v.arabic} [${[...v.readers.keys()].map(shortName).join(", ")}]`).join("; ")}` : ""}`);
  }
  for (const [key, pos] of [["98:6", 16], ["11:27", 19], ["49:14", 20]]) {
    const vs = at(key, pos), added = vs.filter((v) => v.kind === "hamza-added");
    assert(`${key} word ${pos}: hamza-added, not decided by rule`, added.length > 0 && !added.some(byRule), `${added.length} hamza-added rows (${added.map((v) => `${v.arabic} ${v.effect}`).join("; ")})`);
  }
  {
    const vs = at("49:14", 6).filter((v) => v.kind === "hamza-dropped" && v.source === "kfgqpc");
    const ok = vs.length > 0 && vs.every((v) => v.ruleEffect?.reason.startsWith("rule A"));
    assert("49:14 word 6: decided by rule A (Warsh and as-Sūsī, KFGQPC only)", ok, vs.map((v) => `${v.arabic} [${[...v.readers.keys()].map(shortName).join(", ")}] ${v.ruleEffect?.reason ?? v.ruleHeld ?? v.lkReason}`).join("; "));
  }
  {
    const vs = at("9:37", 26).filter((v) => v.kind === "hamza-dropped" && v.source === "kfgqpc");
    const ok = vs.length > 0 && vs.every((v) => v.ruleEffect?.reason.startsWith("rule B"));
    assert("9:37 word 26: decided by rule B", ok, vs.map((v) => `${v.arabic} [${[...v.readers.keys()].map(shortName).join(", ")}] ${v.ruleEffect?.reason ?? v.ruleHeld ?? v.lkReason}`).join("; "));
  }
  const lk = count(variants, (v) => v.lkEffect);
  const want = { "same-lemma": 15754, undecided: 6702, "other-lemma": 221, "other-root": 36 };
  assert("--no-rules (lookup only) gives the earlier totals: same-lemma 15,754, undecided 6,702, other-lemma 221, other-root 36",
    Object.entries(want).every(([k, x]) => lk[k] === x) && Object.keys(lk).length === 4, show(lk));
}
console.log(`\n${results.filter(Boolean).length} of ${results.length} assertions pass. Written: ${L.TEST} (reading_variant, reading_variant_reader)`);
test.close();

// ── --into-corpus: the slim tables into quran.db ────────────────────────────
// Only with the flag, and only when every assertion passed. One transaction drops and recreates
// these three tables and nothing else, and sets three corpus_meta keys (corpus_version and
// schema_version are left alone). Without the flag quran.db is only ever opened read-only.
if (process.argv.includes("--into-corpus")) {
  if (results.some((x) => !x)) { console.error("\n--into-corpus: not written, an assertion failed."); process.exit(1); }
  const q = new DatabaseSync(L.QURAN);
  q.exec("PRAGMA foreign_keys = ON");
  const before = new Map(q.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'").all()
    .map((r) => r.name).filter((t) => !/^reading_/.test(t) && !/_fts/.test(t)).map((t) => [t, q.prepare(`SELECT count(*) AS n FROM "${t}"`).get().n]));
  const tIds = new Map(L.TRANSMITTERS.map((t, i) => [t, i + 1]));
  const hasText = new Set(L.TEXTS.map((T) => T.taysir));
  try {
    q.exec("BEGIN IMMEDIATE");
    q.exec(`
      DROP TABLE IF EXISTS reading_variant_readers;
      DROP TABLE IF EXISTS reading_variants;
      DROP TABLE IF EXISTS reading_transmitters;
      CREATE TABLE reading_transmitters (
          id          INTEGER PRIMARY KEY,   -- 1–14, at-Taysīr's order
          reader      TEXT    NOT NULL,      -- as the dataset names him, e.g. 'Nāfiʿ'
          transmitter TEXT    NOT NULL,      -- e.g. 'Warš'
          has_text    INTEGER NOT NULL,      -- 1: a King Fahd Complex text of this transmission exists
          UNIQUE(reader, transmitter)
      );
      CREATE TABLE reading_variants (
          id               INTEGER PRIMARY KEY,
          verse_key        TEXT    NOT NULL,
          word_position    INTEGER,          -- null where the reading spans two of our words
          word_positions   TEXT    NOT NULL, -- '21+22' for such a stretch, else the same number
          variant_arabic   TEXT,
          variant_translit TEXT,             -- at-Taysīr's transliteration; null for a KFGQPC-only reading
          arabic_source    TEXT,             -- 'kfgqpc:<text>' | 'converted' | 'omitted'
          source           TEXT    NOT NULL, -- 'taysir' | 'kfgqpc' | 'both'
          kind             TEXT    NOT NULL,
          effect           TEXT    NOT NULL, -- same-lemma | other-lemma | other-root | undecided
          effect_lemma     TEXT,
          effect_root      TEXT,
          effect_found_at  TEXT,             -- where the word was found, the rule, or why not
          effect_by        TEXT,             -- 'lookup' | 'rule' | 'pronunciation' | null
          checked          TEXT    NOT NULL, -- 'two-sources' | 'one-source'
          decision         TEXT,
          decision_note    TEXT
      );
      CREATE TABLE reading_variant_readers (
          variant_id     INTEGER NOT NULL REFERENCES reading_variants(id),
          transmitter_id INTEGER NOT NULL REFERENCES reading_transmitters(id),
          PRIMARY KEY (variant_id, transmitter_id)
      );
      CREATE INDEX idx_rv_place      ON reading_variants(verse_key, word_position);
      CREATE INDEX idx_rv_kind       ON reading_variants(kind);
      CREATE TABLE IF NOT EXISTS corpus_meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);`);
    const insT = q.prepare("INSERT INTO reading_transmitters VALUES (?,?,?,?)");
    for (const t of L.TRANSMITTERS) insT.run(tIds.get(t), L.readerOf(t).replace(/^\d+ /, ""), t.match(/\((.*)\)$/)[1], hasText.has(t) ? 1 : 0);
    const insV2 = q.prepare("INSERT INTO reading_variants VALUES (" + Array(17).fill("?").join(",") + ")");
    const insR2 = q.prepare("INSERT INTO reading_variant_readers VALUES (?,?)");
    for (const v of variants) {
      const dc = decisionOf(v);
      insV2.run(v.id, v.place.key, v.place.word ? v.place.word.pos : null, v.place.positions.join("+"), v.arabic, v.translit, v.arabicSource,
        v.source, v.kind, v.effect, v.effLemma ?? null, v.effRoot ?? null, v.effReason ?? null, v.effectBy, v.checked, dc?.decision ?? null, dc?.note ?? null);
      for (const t of v.readers.keys()) insR2.run(v.id, tIds.get(t));
    }
    const setM = q.prepare("INSERT INTO corpus_meta (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value");
    setM.run("readings_built", new Date().toISOString());
    setM.run("readings_status", "draft");
    setM.run("readings_sources", "at-Taysīr (ad-Dānī), seven readers and fourteen transmitters, from Corpus Coranicum via github.com/arnizamani/corpus_coranicum_variants_dataset (data: CC BY-SA 4.0); King Fahd Complex (KFGQPC) Qur'an texts of " +
      L.TEXTS.filter((T) => T.id !== "hafs").map((T) => T.taysir.match(/\((.*)\)$/)[1]).join(", ") + " (and its Ḥafṣ text as the control)");
    q.exec("COMMIT");
  } catch (e) {
    try { q.exec("ROLLBACK"); } catch {}
    throw e;
  }
  q.exec("PRAGMA wal_checkpoint(TRUNCATE)");   // the file on disk holds everything (the loader hashes it)
  // verify
  const nT = q.prepare("SELECT count(*) AS n FROM reading_transmitters").get().n;
  const nV = q.prepare("SELECT count(*) AS n FROM reading_variants").get().n;
  const nR = q.prepare("SELECT count(*) AS n FROM reading_variant_readers").get().n;
  const t2 = new DatabaseSync(L.TEST, { readOnly: true });
  const tV = t2.prepare("SELECT count(*) AS n FROM reading_variant").get().n, tR = t2.prepare("SELECT count(*) AS n FROM reading_variant_reader").get().n;
  t2.close();
  const fk = q.prepare("PRAGMA foreign_key_check").all();
  const ic = q.prepare("PRAGMA integrity_check").all().map((r) => Object.values(r)[0]).join("; ");
  const changed = [...before].filter(([t, n0]) => q.prepare(`SELECT count(*) AS n FROM "${t}"`).get().n !== n0);
  console.log(`\n--into-corpus: written to ${L.QURAN}`);
  console.log(`  reading_transmitters ${nT}, reading_variants ${n(nV)} (test db ${n(tV)}), reading_variant_readers ${n(nR)} (test db ${n(tR)})`);
  console.log(`  foreign_key_check: ${fk.length ? JSON.stringify(fk.slice(0, 5)) : "ok"}; integrity_check: ${ic}`);
  console.log(`  other tables' row counts unchanged by this write: ${changed.length ? "NO: " + changed.map(([t]) => t).join(", ") : "yes"} (${before.size} tables)`);
  console.log(`  corpus_meta: ${q.prepare("SELECT key || ' = ' || value AS kv FROM corpus_meta ORDER BY key").all().map((r) => r.kv).join(" | ")}`);
  q.close();
}
