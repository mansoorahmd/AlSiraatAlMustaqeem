// Build the table of variant readings (qirāʾāt) in the TEST database: who reads each word of the
// Qur'an otherwise than our Ḥafṣ text, how, in Arabic, and whether our own corpus has the reading's
// word as written (under the same lemma, another lemma of the same root, or another root).
//
// Sources (all read-only; quran.db is opened read-only and never written):
//   at-Taysīr (ad-Dānī), seven readers and fourteen transmitters, from Corpus Coranicum via
//     Nizamani's dataset (sources/corpus-coranicum-variants/data/all_variants_fixed.json); the CSV
//     next to it gives only the reference transliteration (Ḥafṣ, Cairo 1924) per word.
//   the King Fahd Complex (KFGQPC) full texts of seven transmissions (sources/kfgqpc).
//   quran.com's qirāʾāt data (Quran Foundation API), as archived by the kit in
//     quran-db-kit/data/qiraat: a third witness only (step 3b). It makes no row; it says whether it
//     gives a transmitter the same reading. --no-quran-com builds without it.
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
const rawAlts = new Map();  // "key|ccpos" → Map(transmitter → every reading listed for him, in order, the reference included)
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
      { const k0 = `${key}|${p}`; (rawAlts.get(k0) ?? rawAlts.set(k0, new Map()).get(k0)).set(t, alts); }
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
const kfStreams = new Map();  // text id → Map(sura → printed tokens, each with its āyah, and the word of ours it pairs with)
for (const T of L.TEXTS) {
  const th = L.loadKfgqpc(T);
  kfStreams.set(T.id, th);
  const m = new Map(), bm = new Map(), labels = {};
  let blockWords = 0;
  for (const [sura, a] of streams) {
    const { pairs, blocks } = L.alignStreams(a, th.get(sura) ?? []);
    for (const [o, t] of pairs) {
      const r = L.compareUnits(L.units(o.arabic, "ours"), L.units(t.arabic, T.enc), { inl: o.inl });
      labels[r.label] = (labels[r.label] ?? 0) + 1;
      m.set(`${o.key}|${o.pos}`, { arabic: t.arabic, label: r.label, detail: r.detail });
      t.our = o; t.label = r.label;
    }
    for (const b of blocks) {
      blockWords += b.ours.length;
      for (const o of b.ours) bm.set(`${o.key}|${o.pos}`, { theirs: b.theirs.map((w) => w.arabic).join(" "), oursCount: b.ours.length, theirsCount: b.theirs.length });
      for (const t of b.theirs) { t.block = true; t.blockKey = b.ours[0]?.key ?? null; t.blockSpan = new Set(b.ours.map((o) => o.key)).size; }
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
const convStats = { tried: 0, ok: 0, failed: 0, omitted: 0, identityBad: 0, failedList: [], rejected: 0, rejectedBy: {}, rejectedList: [] };
// every shape of neighbouring letters our text and the Complex's seven texts have (the plausibility check)
const ATTESTED = L.attestedShapes([...[...words.values()].flatMap((ws) => ws.map((w) => w.arabic)),
  ...[...kfStreams.values()].flatMap((m) => [...m.values()].flatMap((toks) => toks.map((t) => t.arabic)))]);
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
      const pv = id && L.compareUnits(L.units(pl.hafs, "ours"), L.units(id.arabic, "ours")).label === "same" ? (inl ? { arabic: c.arabic } : L.plausible(c.arabic, L.softenY(rd.refT, rd.translit), ATTESTED)) : undefined;
      const bad = pv ? pv.reason ?? null : undefined;
      if (pv?.respelt) { convStats.respelt = (convStats.respelt ?? 0) + 1; convStats.respeltList = [...(convStats.respeltList ?? []), `${pl.key}:${pl.positions.join("+")} ${rd.translit}: ${c.arabic} → ${pv.arabic}`]; }
      if (pv) { v.made = pv.arabic ?? c.arabic; v.joined = !!c.joined; }   // for comparing with the printed texts, plausible or not
      if (bad === null) { v.conv = pv.arabic; convStats.ok++; }
      else if (bad) {
        // made, but implausible: no Arabic is shown for it, only the transliteration
        v.convRejected = bad; convStats.rejected++; convStats.rejectedBy[bad.replace(/ \(.*\)$/, "")] = (convStats.rejectedBy[bad.replace(/ \(.*\)$/, "")] ?? 0) + 1;
        convStats.rejectedList.push(`${pl.key}:${pl.positions.join("+")} ${rd.refT} → ${rd.translit}: ${c.arabic} (${bad})`);
      }
      else { convStats.identityBad++; convStats.failed++; convStats.failedList.push(`${pl.key}:${pl.positions.join("+")} ${rd.refT} → ${rd.translit}`); }
    } else { convStats.failed++; convStats.failedList.push(`${pl.key}:${pl.positions.join("+")} ${rd.refT} → ${rd.translit}`); }
    const ownLabels = v.made && pl.word ? L.compareUnits(L.units(pl.hafs, "ours"), L.units(v.made, "ours"), { inl }).labels : [];
    for (const t of rd.transmitters) {
      const T = textOf.get(t);
      const r = { taysir: true, kfArabic: null, kfLabel: null, agrees: null };
      if (T && pl.word) {
        const k = `${pl.key}|${pl.word.pos}`, w = kf.get(T.id).get(k), b = kfBlock.get(T.id).get(k);
        if (w) {
          r.kfArabic = w.arabic; r.kfLabel = w.label;
          if (v.omitted) r.agrees = false;
          else if (v.made && !ownLabels.length) r.agrees = null;   // the reading does not show in writing (a joining vowel)
          else if (w.label === "same") r.agrees = false;
          else if (v.made) {
            // the KFGQPC word is this reading when it differs from the conversion only in
            // pronunciation, or in a hamza where the reading itself is not about a hamza (a
            // transmitter's general rule, as as-Sūsī's يَامُرۡكُمۡ for yaʾmurkum)
            const allowed = new Set(AGREE);
            if (!ownLabels.some((x) => x.startsWith("hamza"))) { allowed.add("hamza-added"); allowed.add("hamza-dropped"); }
            r.agrees = L.compareUnits(L.units(v.made, "ours"), L.units(w.arabic, T.enc), { inl: pl.word.inl }).labels.every((x) => allowed.has(x));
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
      if (v.made) cands.push(L.units(v.made, "ours"));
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
    const exact = v.made ? L.compareUnits(L.units(v.made, "ours"), L.units(r.kfArabic, T.enc)).label === "same" : false;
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
    else if (v.made && pl.word) { const r = L.compareUnits(L.units(pl.hafs, "ours"), L.units(v.made, "ours"), { inl: pl.word.inl }); v.kind = r.label; v.detail = r.detail; }
    else { v.kind = L.kindFromTranslit(v.refT, v.translit); v.detail = "from the transliteration"; }
    if (v.kind === "same" && v.joined) { v.kind = "connected"; v.detail = "a letter's name merged into the next word"; }
    if (v.kind === "same") {   // the Arabic shows no difference: the transliteration's own reading of it
      const k2 = L.kindFromTranslit(v.refT, v.translit);
      v.kind = k2 === "same" ? "vowels" : k2; v.detail = (v.detail ? v.detail + "; " : "") + "seen only in the transliteration";
    }
  } else { v.kind = v.kfLabel; v.detail = v.kfDetail; }
  const rs = [...v.readers.values()];
  const anyT = rs.some((r) => r.taysir), anyK = rs.some((r) => (r.taysir ? r.agrees === true : true));
  v.source = anyT && anyK ? "both" : anyT ? "taysir" : "kfgqpc";   // (checked: after step 3b)
}

// ── each reader's printed word against the reading ──────────────────────────
// 'agrees': his text prints this reading; 'otherwise': it prints another; 'not-compared': it cannot
// be told from the two notations (both differ from Ḥafṣ only in a hamza, where at-Taysīr's
// transliteration and the Complex encode a softened hamza differently; or the reading does not
// show in writing; or his word is in a stretch the pairing could not match). null: no text of his,
// or the row is his text's own reading.
const compareStats = { agrees: 0, otherwise: 0, "not-compared": 0 };
for (const v of variants) {
  const own = v.made && v.place.word ? L.compareUnits(L.units(v.place.hafs, "ours"), L.units(v.made, "ours"), { inl: v.place.word.inl }).labels : [];
  const ownHamza = own.length > 0 && own.every((x) => x.startsWith("hamza"));
  for (const r of v.readers.values()) {
    if (!r.kfArabic || !r.taysir) { r.compared = null; continue; }
    r.compared = r.agrees === true ? "agrees"
      : r.agrees === false ? (ownHamza && /^hamza/.test(r.kfLabel ?? "") ? "not-compared" : "otherwise")
      : "not-compared";
    compareStats[r.compared]++;
  }
}

// ── step 3b: quran.com's data (Quran Foundation API), a third witness for the seven ──
// It lists a selection of the places where the ten readers differ, each reading attributed to
// readers and transmitters. It makes no row here: it only says, for a reading of ours on a word it
// lists, whether it gives that transmitter the same reading. Its Arabic is typed by hand (a phrase
// with a word of context or an ellipsis, plain spelling, marks left off), so the two notations are
// never compared letter for letter. Instead, at a word of ours each of its readings is scored by
// its nearest token to that word. The word is one it lists when its Ḥafṣ reading has our Ḥafṣ
// word (the same letters) and another of its readings is further from it. A reading of ours is
// one of its readings when it is nearer that reading than its Ḥafṣ reading.
// Per transmitter of a reading of ours (qf):
//   agrees        it gives him this reading
//   as-hafs       it gives him its Ḥafṣ reading there
//   otherwise     it gives him another of its readings
//   not-compared  it lists the word, and our reading cannot be told from its readings (no Arabic
//                 of ours, a tie between its readings, or he is not attributed there)
//   null          it lists nothing on the word, or not this reading (Ḥafṣ himself is never set)
// What it gives one of the seven and we do not list for him goes to the review list
// (reading_qf_only in the test database), never into the corpus.
const QF_ON = !process.argv.includes("--no-quran-com");
const qfStats = { junctures: 0, noHafs: 0, beyondTheSeven: 0, sevenDiffer: 0, noPosition: 0, notLocated: 0, relocated: 0, words: 0, readersCovered: 0, readersMissing: 0, unmapped: [] };
const qfOnly = [];   // { j, readingId, reason, ts: [transmitter], ours: [variant] }
let qfDownloaded = null;
if (QF_ON) {
  const qf = L.loadQuranCom();
  qfDownloaded = qf.downloaded;
  const QF_HAFS = L.TRANSMITTERS[9];
  const unmappedBefore = new Map(L.unmapped);
  const dist = (a, b) => { const d = L.compareUnits(a, b).detail; return d ? d.split("; ").length : 0; };
  // its text in the strict notation (it types ءَا as an alif with a madda)
  const qfUnits = (tok) => L.units(tok.normalize("NFC").replace(/آ/g, "ءَا"), "ours");
  // the same word in the two notations: no letter differs and no hamza is added (marks, an alif's
  // spelling and a hamza it leaves off an alif are its typing)
  const sameWord = (wu, tu) => { const ls = L.compareUnits(wu, tu).labels; return !ls.includes("letters") && !ls.includes("hamza-added"); };
  // where its Ḥafṣ reading differs from its other readings, as typed: each such token must be one word of the āyah, and only one
  const relocate = (j, hafsId) => {
    const H = j.readings.find((y) => y.id === hafsId);
    const others = j.readings.filter((y) => y.id !== hafsId).map((y) => new Set(y.tokens));
    const ws = words.get(j.key) ?? [], found = new Set();
    for (const tok of H.tokens.filter((t) => others.some((s) => !s.has(t)))) {
      const tu = qfUnits(tok);
      const hits = ws.filter((w) => sameWord(L.units(w.arabic, "ours"), tu));
      if (hits.length !== 1) return null;
      found.add(hits[0].pos);
    }
    return found.size ? [...found].sort((a, b) => a - b) : null;
  };
  const RANK = { agrees: 3, "as-hafs": 2, otherwise: 2, "not-compared": 1 };
  const setQf = (r, val, arabic = null) => { if ((RANK[val] ?? 0) > (RANK[r.qf] ?? 0)) { r.qf = val; r.qfArabic = arabic; } };
  for (const j of qf.junctures) {
    qfStats.junctures++;
    const hafsId = j.byT.get(QF_HAFS) ?? null;
    if (hafsId === null) { qfStats.noHafs++; continue; }
    const seven = [...j.byT].filter(([t, y]) => t !== QF_HAFS && y !== null && y !== hafsId);
    if (!seven.length) { qfStats.beyondTheSeven++; continue; }
    qfStats.sevenDiffer++;
    const review = (pairs, reason, ours = []) => {
      const by = new Map();
      for (const [t, y] of pairs) (by.get(y) ?? by.set(y, []).get(y)).push(t);
      for (const [y, ts] of by) { qfOnly.push({ j, readingId: y, reason, ts, ours }); qfStats.readersMissing += ts.length; }
    };
    // each reading's tokens, and each two neighbours joined (one word of ours can be two of its tokens)
    const cands = new Map(j.readings.map((y) => [y.id, [...y.tokens, ...y.tokens.slice(1).map((t, i) => y.tokens[i] + t)].map((tok) => ({ tok, u: qfUnits(tok) }))]));
    const best = (u, id) => { let b = null; for (const c of cands.get(id)) { const d = dist(u, c.u); if (!b || d < b.d) b = { d, tok: c.tok, u: c.u }; } return b; };
    let located = false;
    const matched = [], oursHere = [];
    const at = (positions) => { for (const p of positions) {
      const W = ourWord(j.key, p);
      if (!W) continue;
      const wu = L.units(W.arabic, "ours");
      const hb = best(wu, hafsId);
      if (!hb || !sameWord(wu, hb.u)) continue;                         // its Ḥafṣ reading does not have our word
      located = true;
      const sW = new Map(j.readings.map((y) => [y.id, best(wu, y.id)]));
      if (!j.readings.some((y) => y.id !== hafsId && (sW.get(y.id)?.d ?? Infinity) > hb.d)) continue;   // its readings do not differ on this word
      qfStats.words++;
      for (const v of byWord.get(`${j.key}|${p}`) ?? []) {
        if (PRONUNCIATION.has(v.kind)) continue;                         // it lists no pronunciation-only reading
        oursHere.push(v);
        const ru = v.made ? L.units(v.made, "ours") : v.arabic ? L.units(v.arabic, v.arabicEnc) : null;
        if (!ru) { for (const [t, r] of v.readers) if (t !== QF_HAFS) setQf(r, "not-compared"); continue; }
        const sR = new Map(j.readings.map((y) => [y.id, best(ru, y.id)]));
        const min = Math.min(...[...sR.values()].map((b) => b?.d ?? Infinity));
        const M = new Set([...sR].filter(([, b]) => b && b.d === min).map(([id]) => id));
        if (M.has(hafsId)) {
          // nearest its Ḥafṣ reading: not a reading it lists, unless another reading with other words is as near (a tie)
          if ([...M].some((id) => sR.get(id).tok !== sR.get(hafsId).tok)) for (const [t, r] of v.readers) if (t !== QF_HAFS) setQf(r, "not-compared");
          continue;
        }
        matched.push({ v, ids: M });
        for (const [t, r] of v.readers) {
          if (t === QF_HAFS) continue;
          const y = j.byT.get(t) ?? null;
          if (y === null) setQf(r, "not-compared");
          else if (M.has(y)) setQf(r, "agrees", sR.get(y).tok);
          else setQf(r, y === hafsId ? "as-hafs" : "otherwise", sW.get(y)?.tok ?? null);
        }
      }
    } };
    at(j.positions);
    if (!located) {
      // no position, or a wrong one: the place is found by its wording where that names one word of the āyah
      const found = relocate(j, hafsId);
      if (found) { at(found); if (located) { j.given = j.positions; j.positions = found; qfStats.relocated++; } }
    }
    if (!located) {
      if (j.positions.length) qfStats.notLocated++; else qfStats.noPosition++;
      review(seven, j.positions.length ? "its word position does not hold its Ḥafṣ reading in our text" : "no word position in quran.com's data");
      continue;
    }
    const missing = { listed: [], other: [], none: [] };
    for (const [t, y] of seven) {
      const rows = matched.filter((m) => m.ids.has(y));
      if (rows.some((m) => m.v.readers.has(t))) qfStats.readersCovered++;
      else (rows.length ? missing.listed : oursHere.length ? missing.other : missing.none).push([t, y]);
    }
    review(missing.listed, "our reading here does not list him", oursHere);
    review(missing.other, "none of our readings on this word is this one", oursHere);
    review(missing.none, "no reading of ours on this word");
  }
  // its hand-typed text may hold characters of no table: counted here, not among ours
  qfStats.unmapped = [...L.unmapped].filter(([c, k]) => (unmappedBefore.get(c) ?? 0) !== k).map(([c, k]) => `U+${c.codePointAt(0).toString(16).toUpperCase()}×${k - (unmappedBefore.get(c) ?? 0)}`);
  L.unmapped.clear(); for (const [c, k] of unmappedBefore) L.unmapped.set(c, k);
}
// checked: the most sources that give one transmitter the reading (at-Taysīr, his printed text, quran.com's data)
for (const v of variants) {
  let most = 0;
  for (const r of v.readers.values()) most = Math.max(most, (r.taysir ? 1 : 0) + ((r.taysir ? r.agrees === true : true) ? 1 : 0) + (r.qf === "agrees" ? 1 : 0));
  v.checked = most >= 3 ? "three-sources" : most === 2 ? "two-sources" : "one-source";
}
const qfBy = { agrees: 0, "as-hafs": 0, otherwise: 0, "not-compared": 0 };
for (const v of variants) for (const r of v.readers.values()) if (r.qf) qfBy[r.qf]++;
const QF_CHECK = QF_ON
  ? `Quran.com's data (Quran Foundation API, downloaded ${String(qfDownloaded ?? "").slice(0, 10)}) lists a difference among the seven readers on ${n(qfStats.words)} of our words. ` +
    `Where a reading of ours is one it lists, it gives the transmitter the same reading ${n(qfBy.agrees)} times, its Ḥafṣ reading ${n(qfBy["as-hafs"])} times and another reading ${n(qfBy.otherwise)} times; ` +
    `${n(qfBy["not-compared"])} could not be compared. It adds no reading here: the ${n(qfStats.readersMissing)} times it gives one of these transmitters a reading we do not list for him are kept for review and not shown.`
  : null;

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

// ── step 4c: a whole āyah as one transmitter reads it ──────────────────────────
// PRINTED (the seven transmissions with a King Fahd Complex text): that text's words for the
// stretch our āyah covers, exactly as printed (a pause mark written on a word stays with it). A
// printed word belongs to the āyah of the word of ours it pairs with; an unpaired stretch belongs
// to the āyah of its first word of ours (or, with none, to the āyah of the printed word before
// it) and all of it counts as differing. A standalone token with no letter (the āyah-end number,
// a rubʿ sign) is not kept; where one of their āyāt ends inside ours, `their_breaks` says after
// which word. RECONSTRUCTED (the six with none): the transmitter's complete word-by-word reading
// in the at-Taysīr dataset (his own row, else his reader's, else the reference): where it is the
// reference, our Ḥafṣ word; where it differs, the reading made into Arabic from its
// transliteration (the conversion of step 2). Nothing else is added: no rule is applied.
const HAFS_T = "5 ʿĀṣim (Ḥafṣ)";
const ourToCc = new Map();
for (const [ck, m] of ccMap) if (m.parts === 1 && m.ours.length === 1) ourToCc.set(`${ck.split("|")[0]}|${m.ours[0]}`, +ck.split("|")[1]);
const rowsByT = new Map();   // transmitter → Map(placeKey → [variant rows at-Taysīr gives him there, by id])
for (const v of variants) for (const [t, r] of v.readers) if (r.taysir) {
  if (!rowsByT.has(t)) rowsByT.set(t, new Map());
  const m = rowsByT.get(t), pk = v.place.positions.length > 1 ? `${v.place.key}|${v.place.positions[0]}+` : v.place.pk;
  (m.get(pk) ?? m.set(pk, []).get(pk)).push(v);
}
const verseKeysInOrder = [...words.keys()].sort((a, b) => { const [s1, a1] = a.split(":").map(Number), [s2, a2] = b.split(":").map(Number); return s1 - s2 || a1 - a2; });

/** The transmitter's reading of one āyah, word slot by word slot: { slots: [{text, changed, alternatives}], recon: Map(pos → text) } */
function reconstruct(t, key) {
  const ws = words.get(key) ?? [];
  const mine = rowsByT.get(t) ?? new Map();
  const slots = [];
  const recon = new Map();
  for (let i = 0; i < ws.length; i++) {
    const w = ws[i];
    // a place that spans this and the next word (a stretch) is read as one
    const stretchRows = mine.get(`${key}|${w.pos}+`);
    const stretch = stretchRows ? [null, stretchRows] : undefined;
    const single = mine.get(`${key}|${w.pos}`);
    const cc = ourToCc.get(`${key}|${w.pos}`) ?? w.pos;
    const listed = rawAlts.get(`${key}|${cc}`)?.get(t) ?? null;
    const alternatives = !!listed && listed.length > 1;
    let row = null;
    if (stretch) row = stretch[1][0];
    else if (single) {
      const first = listed?.[0];
      const refT = ref.get(`${key}|${cc}`);
      if (first && refT !== undefined && L.normTranslit(first) === L.normTranslit(refT)) row = null;   // he reads the reference first
      else row = (first && single.find((v) => v.translit && L.normTranslit(v.translit) === L.normTranslit(first))) ?? single[0];
    }
    const refAt = ref.get(`${key}|${cc}`);
    const alt = alternatives ? listed.map((a) => ({ translit: a, hafs: refAt !== undefined && L.normTranslit(a) === L.normTranslit(refAt) })) : null;
    if (!row) { slots.push({ text: w.arabic, changed: false, alt, from: "hafs" }); recon.set(w.pos, w.arabic); continue; }
    // our Ḥafṣ word, the Complex's print of a transmitter who reads the same, the conversion of the
    // transliteration (not confirmed by a printed text), or, where no plausible Arabic was made,
    // the transliteration itself (its spaces kept inside the one word)
    const from = row.omitted ? "omitted" : row.conv ? (/^kfgqpc:/.test(row.arabicSource ?? "") ? "printed" : "converted") : row.arabic ? "printed" : "unconverted";
    const text = from === "omitted" ? "" : from === "unconverted" ? L.cleanTranslit(row.translit).replace(/\s+/g, "\u00A0") : (row.conv ?? row.arabic);
    slots.push({ text, changed: true, alt, from });
    if (!stretch) recon.set(w.pos, text);
    if (stretch) i += row.place.positions.length - 1;
  }
  return { slots, recon };
}
/** Slots → the āyah's text, and the 1-based token numbers that differ, are converted or left in
 *  transliteration, and carry alternatives (on a slot's first token, with every reading listed). */
function tokensOf(slots) {
  const toks = [], differs = [], alts = [], converted = [], unconverted = [];
  for (const s of slots) s.text.split(/ +/).filter(Boolean).forEach((tok, j) => {
    toks.push(tok);
    if (s.changed) differs.push(toks.length);
    if (s.from === "converted") converted.push(toks.length);
    if (s.from === "unconverted") unconverted.push(toks.length);
    if (s.alt && j === 0) alts.push({ word: toks.length, listed: s.alt });
  });
  return { text: toks.join(" "), differs, alts, converted, unconverted };
}

const verseRows = [];   // { t, key, basis, text, theirVerses, theirBreaks, differs, alternatives, note }
const printedStats = {};
for (const T of L.TEXTS) {
  if (T.id === "hafs") continue;
  const byAyah = new Map();   // our key → printed tokens
  let spanning = 0;
  for (const [sura, toks] of kfStreams.get(T.id)) {
    let last = null;
    const pending = [];
    for (const tok of toks) {
      let k = tok.our ? tok.our.key : tok.block ? tok.blockKey : null;
      if (tok.block && tok.blockSpan > 1) spanning++;
      if (!k) { if (last) k = last; else { pending.push(tok); continue; } }
      for (const p of pending.splice(0)) (byAyah.get(k) ?? byAyah.set(k, []).get(k)).push(p);
      (byAyah.get(k) ?? byAyah.set(k, []).get(k)).push(tok);
      last = k;
    }
  }
  let empty = 0;
  for (const key of verseKeysInOrder) {
    const toks = byAyah.get(key) ?? [];
    const sura = key.split(":")[0];
    if (!toks.length) {
      empty++;
      verseRows.push({ t: T.taysir, key, basis: "printed", text: null, theirVerses: null, theirBreaks: null, differs: "", alternatives: null, note: "no words of this āyah in this printed text", converted: null, unconverted: null, unpaired: null });
      continue;
    }
    const ayat = [...new Set(toks.map((x) => x.aya))];
    const breaks = [];
    toks.forEach((x, i) => { if (i + 1 < toks.length && toks[i + 1].aya !== x.aya) breaks.push(`${i + 1}=${sura}:${x.aya}`); });
    const differs = toks.map((x, i) => (x.block || (x.label && x.label !== "same") ? i + 1 : 0)).filter(Boolean);
    const unpaired = toks.map((x, i) => (x.block ? i + 1 : 0)).filter(Boolean);
    verseRows.push({
      t: T.taysir, key, basis: "printed", text: toks.map((x) => x.arabic).join(" "),
      theirVerses: ayat.length === 1 ? `${sura}:${ayat[0]}` : `${sura}:${ayat[0]}-${sura}:${ayat[ayat.length - 1]}`,
      theirBreaks: breaks.length ? breaks.join(",") : null, differs: differs.join(","), alternatives: null, note: null,
      converted: null, unconverted: null, unpaired: unpaired.length ? unpaired.join(",") : null,
    });
  }
  printedStats[T.id] = { spanning, empty };
}

// the method's test: reconstruct the seven printed transmissions the same way and set each word
// against its print (strict comparison), beside our Ḥafṣ word against the same print
const reconCheck = {};
for (const T of L.TEXTS) {
  if (T.id === "hafs") continue;
  const s = { words: 0, same: 0, hafsSame: 0, byLabel: {}, blockWords: 0 };
  const recon = new Map();
  for (const key of verseKeysInOrder) for (const [pos, text] of reconstruct(T.taysir, key).recon) recon.set(`${key}|${pos}`, text);
  for (const toks of kfStreams.get(T.id).values()) for (const tok of toks) {
    if (!tok.our) { if (tok.block) s.blockWords++; continue; }
    const r = recon.get(`${tok.our.key}|${tok.our.pos}`);
    if (r === undefined) continue;
    s.words++;
    if (tok.label === "same") s.hafsSame++;
    const lab = L.compareUnits(L.units(r, "ours"), L.units(tok.arabic, T.enc), { inl: tok.our.inl }).label;
    if (lab === "same") s.same++; else s.byLabel[lab] = (s.byLabel[lab] ?? 0) + 1;
  }
  reconCheck[T.id] = s;
}
const covered = new Set(L.TEXTS.map((T) => T.taysir));
for (const t of L.TRANSMITTERS) {
  if (t === HAFS_T || covered.has(t)) continue;
  for (const key of verseKeysInOrder) {
    const { slots } = reconstruct(t, key);
    const { text, differs, alts, converted, unconverted } = tokensOf(slots);
    verseRows.push({ t, key, basis: "reconstructed", text, theirVerses: null, theirBreaks: null, differs: differs.join(","),
      alternatives: alts.length ? JSON.stringify(alts) : null, note: null,
      converted: converted.length ? converted.join(",") : null, unconverted: unconverted.length ? unconverted.join(",") : null, unpaired: null });
  }
}
const pct = (a, b) => (b ? (100 * a / b).toFixed(1) : "0.0");
const checkVals = Object.values(reconCheck).map((s) => +pct(s.same, s.words));
const hafsVals = Object.values(reconCheck).map((s) => +pct(s.hafsSame, s.words));
const stillDiffer = {};
for (const s of Object.values(reconCheck)) for (const [k, v] of Object.entries(s.byLabel)) stillDiffer[k] = (stillDiffer[k] ?? 0) + v;
const KIND_WORDS = { "hamza-dropped": "a hamza less", silah: "a lengthened pronoun", imala: "imāla", connected: "where words join", vowels: "vowels", alif: "a long ā", letters: "letters", "hamza-added": "a hamza more", ishmam: "ishmām" };
const topKinds = Object.entries(stillDiffer).sort((a, b) => b[1] - a[1]).slice(0, 4).map(([k]) => KIND_WORDS[k] ?? k);
const RECON_CHECK = `Rebuilt the same way, the seven transmissions that have a printed text match that print word for word ` +
  `in ${Math.min(...checkVals)}–${Math.max(...checkVals)}% of their words, where our Ḥafṣ text unchanged matches it in ` +
  `${Math.min(...hafsVals)}–${Math.max(...hafsVals)}%; the words still differing are mostly ${topKinds.slice(0, -1).join(", ")} and ${topKinds[topKinds.length - 1]}.`;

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

test.exec(`DROP TABLE IF EXISTS reading_review; DROP TABLE IF EXISTS reading_qf_only;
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
    checked TEXT NOT NULL,           -- 'three-sources' | 'two-sources' | 'one-source': the most sources giving one transmitter the reading
    decision TEXT, decision_note TEXT   -- copied from sources/qiraat-decisions.db at build time
  );
  CREATE TABLE reading_variant_reader (
    variant_id INTEGER NOT NULL REFERENCES reading_variant(id),
    transmitter TEXT NOT NULL,       -- one of the fourteen, e.g. '1 Nāfiʿ (Warš)'
    reader TEXT NOT NULL,            -- e.g. '1 Nāfiʿ'
    taysir INTEGER NOT NULL,         -- 1: at-Taysīr gives this reading for this transmitter here
    kfgqpc_arabic TEXT,              -- the transmitter's KFGQPC word here, as printed (null: no text)
    kfgqpc_label TEXT,               -- that word against ours: same | block | a kind
    kfgqpc_agrees INTEGER,           -- 1 / 0: the KFGQPC word is this reading; null: not known
    qf TEXT,                         -- quran.com's data for him here: agrees | as-hafs | otherwise | not-compared | null (not listed)
    qf_arabic TEXT                   -- the word of its reading for him, as it types it
  );
  CREATE TABLE reading_qf_only (     -- what quran.com's data gives one of the seven and we do not list for him
    n INTEGER PRIMARY KEY,
    juncture_id INTEGER,             -- its own id of the place
    place TEXT,                      -- sūrah:āyah:word(s) as it numbers them; no word where it gives none
    category TEXT,                   -- its own category (A, B, AM, BM), not ours
    hafs_words TEXT,                 -- our Ḥafṣ word(s) at that place
    qf_hafs TEXT,                    -- its Ḥafṣ reading, as typed
    qf_reading TEXT,                 -- the reading it gives them, as typed
    transmitters TEXT,               -- who, short names
    reason TEXT,
    our_readings TEXT                -- the readings of ours on those words, each with its readers
  );
  CREATE INDEX reading_variant_place ON reading_variant (verse_key, our_position);
  CREATE INDEX reading_variant_reader_v ON reading_variant_reader (variant_id);
  CREATE INDEX reading_variant_reader_t ON reading_variant_reader (transmitter);`);
const insV = test.prepare("INSERT INTO reading_variant VALUES (" + Array(27).fill("?").join(",") + ")");
const insR = test.prepare("INSERT INTO reading_variant_reader VALUES (?,?,?,?,?,?,?,?,?)");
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
    insR.run(v.id, t, L.readerOf(t), r.taysir ? 1 : 0, r.kfArabic, r.kfLabel, r.agrees === null ? null : r.agrees ? 1 : 0, r.qf ?? null, r.qfArabic ?? null);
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
// what quran.com's data gives one of the seven and we do not list for him: for the reviewer only
{
  const insQ = test.prepare("INSERT INTO reading_qf_only VALUES (?,?,?,?,?,?,?,?,?,?)");
  const order = (t) => L.TRANSMITTERS.indexOf(t);
  test.exec("BEGIN");
  qfOnly.forEach((q, i) => {
    const j = q.j, text = (id) => j.readings.find((y) => y.id === id)?.text ?? null;
    const oursText = [...new Set(q.ours)].map((v) => `${v.arabic ?? v.translit ?? "-"} [${[...v.readers.keys()].sort((a, b) => order(a) - order(b)).map(shortName).join(", ")}]`).join("; ");
    insQ.run(i + 1, j.id, j.positions.length ? `${j.key}:${j.positions.join("+")}` : j.key, j.category,
      j.positions.map((p) => ourWord(j.key, p)?.arabic ?? "").join(" ") || null, text(j.byT.get(L.TRANSMITTERS[9])), text(q.readingId),
      q.ts.sort((a, b) => order(a) - order(b)).map(shortName).join(", "), q.reason, oursText || null);
  });
  test.exec("COMMIT");
}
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
console.log(`  respelt as our text spells a long vowel before a hamza: ${n(convStats.respelt)}`);
for (const f of (convStats.respeltList ?? []).slice(0, process.argv.includes("--all") ? 1e6 : 10)) console.log(`    respelt: ${f}`);
console.log(`  each reader's printed word against at-Taysīr's reading: agrees ${n(compareStats.agrees)}, otherwise ${n(compareStats.otherwise)}, not compared ${n(compareStats["not-compared"])}`);
console.log(`  made but not plausible, so shown as transliteration only: ${n(convStats.rejected)} (${Object.entries(convStats.rejectedBy).map(([k, x]) => `${k} ${x}`).join(", ")})`);
for (const f of convStats.rejectedList.slice(0, process.argv.includes("--all") ? 1e6 : 20)) console.log(`    not plausible: ${f}`);
const agr = { yes: 0, no: 0, unknown: 0 }, disagree = [];
for (const v of variants) for (const [t, r] of v.readers) if (r.taysir && r.kfArabic) { if (r.agrees === true) agr.yes++; else if (r.agrees === false) { agr.no++; disagree.push(`${v.place.key}:${v.place.positions.join("+")} ${t}: ${v.translit} | ${r.kfArabic} (${r.kfLabel})`); } else agr.unknown++; }
console.log(`  at-Taysīr reading vs the transmitter's KFGQPC word: agrees ${n(agr.yes)}, differs ${n(agr.no)}, not known ${n(agr.unknown)}`);
for (const d of disagree.slice(0, 15)) console.log(`    ${d}`);
if (QF_ON) {
  console.log(`\nquran.com's data (downloaded ${qfDownloaded}): ${n(qfStats.junctures)} places; ${n(qfStats.sevenDiffer)} where one of the seven's transmitters differs from Ḥafṣ, ${n(qfStats.beyondTheSeven)} where only the three other readers do, ${qfStats.noHafs} without Ḥafṣ`);
  console.log(`  of the ${n(qfStats.sevenDiffer)}: ${qfStats.relocated} found by their wording (no position, or a wrong one); not found: ${qfStats.noPosition} without a word position, ${qfStats.notLocated} whose position does not hold its Ḥafṣ reading in our text; the rest touch ${n(qfStats.words)} of our words`);
  console.log(`  per transmitter of a reading of ours: ${show(qfBy)}`);
  console.log(`  by kind: ${show(count(variants.flatMap((v) => [...v.readers.values()].filter((r) => r.qf).map((r) => `${v.kind}/${r.qf}`)), (x) => x))}`);
  console.log(`  its transmitter readings other than Ḥafṣ: ${n(qfStats.readersCovered)} are a reading of ours for him; ${n(qfStats.readersMissing)} are not (reading_qf_only: ${n(qfOnly.length)} rows; ${show(count(qfOnly, (q) => q.reason))})`);
  console.log(`  characters of its text in no table: ${qfStats.unmapped.length ? qfStats.unmapped.join(", ") : "none"}`);
  const sample = (val) => variants.flatMap((v) => [...v.readers].filter(([, r]) => r.qf === val).map(([t, r]) => `${v.place.key}:${v.place.positions.join("+")} ${shortName(t)}: ours ${v.arabic ?? v.translit} | its ${r.qfArabic ?? "-"}`));
  for (const val of ["as-hafs", "otherwise", "not-compared"]) { const s = sample(val); console.log(`  ${val}, ${Math.min(12, s.length)} of ${n(s.length)}:`); for (let i = 0; i < 12 && i < s.length; i++) console.log(`    ${s[Math.floor(i * s.length / 12)]}`); }
  console.log(`  note: ${QF_CHECK}`);
} else console.log("\nquran.com's data: not read (--no-quran-com)");
console.log(`\nKFGQPC: ${n(kfOnly.readers)} transmitter-words where a text differs from ours and at-Taysīr lists nothing for that transmitter; ${n(kfOnly.joined)} joined an at-Taysīr row, ${n(kfOnly.rows)} new rows (${Object.entries(kfOnly.byText).map(([k, v]) => `${k} ${n(v)}`).join(", ")})`);
for (const [id, s] of Object.entries(kfStats)) console.log(`  ${id.padEnd(7)} paired ${n(s.paired)}, in unpaired blocks ${s.blockWords}; ${show(s.labels)}`);
console.log(`  Ḥafṣ control (KFGQPC Ḥafṣ against ours): ${n(variants.filter((v) => !v.translit && v.readers.has("5 ʿĀṣim (Ḥafṣ)")).length)} KFGQPC-only rows`);
console.log(`\nwhole āyāt (reading_verses): ${n(verseRows.length)} rows (${show(count(verseRows, (r) => r.basis))})`);
for (const [id, s] of Object.entries(printedStats)) console.log(`  printed ${id.padEnd(7)} āyāt of ours with no printed word: ${s.empty}; printed words in an unpaired stretch spanning two of our āyāt: ${s.spanning}`);
console.log(`  reconstructed: ${n(verseRows.filter((r) => r.basis === "reconstructed" && r.differs).length)} of ${n(verseRows.filter((r) => r.basis === "reconstructed").length)} āyāt differ from Ḥafṣ somewhere; ${n(verseRows.filter((r) => r.alternatives).length)} have a word with more than one reading listed (the first is shown)`);
console.log("  the method's test: the seven printed transmissions rebuilt the same way, word against their print (strict):");
for (const [id, s] of Object.entries(reconCheck)) {
  console.log(`    ${id.padEnd(7)} ${n(s.words)} words: rebuilt identical ${n(s.same)} (${pct(s.same, s.words)}%), our Ḥafṣ identical ${n(s.hafsSame)} (${pct(s.hafsSame, s.words)}%); rebuilt differing by kind: ${show(s.byLabel)}; unpaired printed words ${s.blockWords}`);
}
console.log(`  note: ${RECON_CHECK}`);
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
  // (since the plausibility check, a conversion it refuses has no Arabic to look up: 14 more undecided)
  const want = { "same-lemma": 15741, undecided: 6716, "other-lemma": 220, "other-root": 36 };
  assert("--no-rules (lookup only) gives the earlier totals: same-lemma 15,741, undecided 6,716, other-lemma 220, other-root 36",
    Object.entries(want).every(([k, x]) => lk[k] === x) && Object.keys(lk).length === 4, show(lk));
}
{
  // 37:130 as Hišām reads it: ʾāl yāsīna, a hamza with a long ā (ءَالْ), never a hamza on an alif and another alif
  const h = verseRows.find((r) => r.t === "4 Ibn ʿĀmir (Hišām)" && r.key === "37:130");
  const want = "\u0621\u064E\u0627\u0644\u0652";
  assert("37:130 Hišām (reconstructed): ʾāl yāsīna is ءَالْ يَاسِينَ, converted, and not أَالْ", !!h && h.text.split(" ")[2] === want + "" && h.converted === "3,4" && h.differs === "3,4", h ? `${h.text} | converted ${h.converted} | differs ${h.differs}` : "missing");
  // no Arabic shown anywhere has a hamza on an alif followed by a bare alif (the class 37:130 was)
  const bad = /[\u0623\u0625][\u064B-\u0650]?\u0627(?![\u064B-\u0652\u0670])/;
  const shown = [...variants.filter((v) => v.arabicSource === "converted").map((v) => `${v.place.key} ${v.arabic}`),
    ...verseRows.filter((r) => r.basis === "reconstructed" && r.converted).flatMap((r) => r.converted.split(",").map((i) => `${r.key} ${r.text.split(" ")[+i - 1]}`))];
  const hits = shown.filter((s) => bad.test(s));
  assert("no converted Arabic shown has a hamza on an alif then a bare alif", !hits.length, hits.slice(0, 5).join("; "));
}
if (QF_ON) {
  const one = variants.find((v) => v.place.key === "1:4" && v.place.word?.pos === 1 && v.translit);
  const who = one ? [...one.readers.values()].filter((r) => r.qf === "agrees").length : 0;
  assert("1:4 word 1: quran.com's data gives every transmitter of the reading the same reading", !!one && who === one.readers.size, `${who} of ${one?.readers.size ?? 0}`);
  const hi = variants.filter((v) => v.place.key === "2:124" && v.place.word?.pos === 3 && v.translit).map((v) => v.readers.get(L.TRANSMITTERS[6])?.qf).filter(Boolean);
  assert("2:124 word 3: quran.com's data gives Hišām the reading at-Taysīr gives him", hi.includes("agrees"), hi.join(", "));
  assert("quran.com's data: no verdict on Ḥafṣ, none on a pronunciation-only reading",
    !variants.some((v) => [...v.readers].some(([t, r]) => r.qf && (t === HAFS_T || PRONUNCIATION.has(v.kind)))));
  const three = variants.filter((v) => v.checked === "three-sources");
  assert("three-sources: at-Taysīr, his own printed text and quran.com's data give one transmitter the reading",
    three.length > 0 && three.every((v) => [...v.readers.values()].some((r) => r.taysir && r.agrees === true && r.qf === "agrees")), `${n(three.length)} readings`);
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
    .map((r) => r.name).filter((t) => !/^reading_/.test(t) && !/_fts/.test(t) && t !== "corpus_meta").map((t) => [t, q.prepare(`SELECT count(*) AS n FROM "${t}"`).get().n]));
  const tIds = new Map(L.TRANSMITTERS.map((t, i) => [t, i + 1]));
  const hasText = new Set(L.TEXTS.map((T) => T.taysir));
  try {
    q.exec("BEGIN IMMEDIATE");
    q.exec(`
      DROP TABLE IF EXISTS reading_verses;
      DROP TABLE IF EXISTS reading_variant_readers;
      DROP TABLE IF EXISTS reading_variants;
      DROP TABLE IF EXISTS reading_transmitters;
      CREATE TABLE reading_transmitters (
          id          INTEGER PRIMARY KEY,   -- 1–14, at-Taysīr's order
          reader      TEXT    NOT NULL,      -- as the dataset names him, e.g. 'Nāfiʿ'
          transmitter TEXT    NOT NULL,      -- e.g. 'Warš'
          has_text    INTEGER NOT NULL,      -- 1: a King Fahd Complex text of this transmission exists
          kfgqpc_text TEXT,                  -- that text's id ('warsh', 'qaloon', …), which names its font; null without one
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
          checked          TEXT    NOT NULL, -- 'three-sources' | 'two-sources' | 'one-source': the most sources giving one transmitter the reading
          decision         TEXT,
          decision_note    TEXT
      );
      CREATE TABLE reading_variant_readers (
          variant_id     INTEGER NOT NULL REFERENCES reading_variants(id),
          transmitter_id INTEGER NOT NULL REFERENCES reading_transmitters(id),
          taysir         INTEGER NOT NULL, -- 1: at-Taysīr gives him this reading here (0: only his printed text shows it)
          kfgqpc_arabic  TEXT,             -- his word here as the Complex prints it (null: no text of his, or no word)
          compared       TEXT,             -- that word against the reading: 'agrees' | 'otherwise' | 'not-compared' | null
          listed         TEXT,             -- JSON [{translit, hafs}]: every reading at-Taysīr lists for him here, in order, when more than one (hafs: it is the reference)
          qf             TEXT,             -- quran.com's data for him here: 'agrees' | 'as-hafs' | 'otherwise' | 'not-compared' | null (it does not list this reading)
          PRIMARY KEY (variant_id, transmitter_id)
      );
      CREATE TABLE reading_verses (
          transmitter_id INTEGER NOT NULL REFERENCES reading_transmitters(id),
          verse_key      TEXT    NOT NULL, -- OUR āyah
          basis          TEXT    NOT NULL, -- 'printed' (the King Fahd Complex text) | 'reconstructed' (from the at-Taysīr dataset)
          text           TEXT,             -- the āyah as he reads it; printed: exactly as printed; null where the print has no word of it
          their_verses   TEXT,             -- printed: his own āyah number(s) for these words, '1:3' or '1:6-1:7'
          their_breaks   TEXT,             -- printed: where one of his āyāt ends inside ours, 'word=āyah' ('4=1:6')
          differs        TEXT    NOT NULL, -- the words (1-based, in text) that differ from Ḥafṣ, comma-separated
          alternatives   TEXT,             -- reconstructed: JSON [{word, listed: [{translit, hafs}]}], every reading the dataset lists for him there, in order (the first is given)
          note           TEXT,
          converted      TEXT,             -- reconstructed: words whose Arabic is converted from the transliteration, no printed text confirming it
          unconverted    TEXT,             -- reconstructed: words left in transliteration (no plausible Arabic could be made)
          unpaired       TEXT,             -- printed: words in a stretch the pairing with our text could not match
          PRIMARY KEY (transmitter_id, verse_key)
      );
      CREATE INDEX idx_rv_place      ON reading_variants(verse_key, word_position);
      CREATE INDEX idx_rv_kind       ON reading_variants(kind);
      CREATE TABLE IF NOT EXISTS corpus_meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);`);
    const insT = q.prepare("INSERT INTO reading_transmitters VALUES (?,?,?,?,?)");
    for (const t of L.TRANSMITTERS) insT.run(tIds.get(t), L.readerOf(t).replace(/^\d+ /, ""), t.match(/\((.*)\)$/)[1], hasText.has(t) ? 1 : 0, L.TEXTS.find((T) => T.taysir === t)?.id ?? null);
    const insW = q.prepare("INSERT INTO reading_verses VALUES (?,?,?,?,?,?,?,?,?,?,?,?)");
    for (const r of verseRows) insW.run(tIds.get(r.t), r.key, r.basis, r.text, r.theirVerses, r.theirBreaks, r.differs, r.alternatives, r.note, r.converted, r.unconverted, r.unpaired);
    const insV2 = q.prepare("INSERT INTO reading_variants VALUES (" + Array(17).fill("?").join(",") + ")");
    const insR2 = q.prepare("INSERT INTO reading_variant_readers VALUES (?,?,?,?,?,?,?)");
    for (const v of variants) {
      const dc = decisionOf(v);
      insV2.run(v.id, v.place.key, v.place.word ? v.place.word.pos : null, v.place.positions.join("+"), v.arabic, v.translit, v.arabicSource,
        v.source, v.kind, v.effect, v.effLemma ?? null, v.effRoot ?? null, v.effReason ?? null, v.effectBy, v.checked, dc?.decision ?? null, dc?.note ?? null);
      for (const [t, r] of v.readers) {
        const cc = v.place.word ? ourToCc.get(`${v.place.key}|${v.place.word.pos}`) ?? v.place.word.pos : null;
        const listed = r.taysir && cc !== null ? rawAlts.get(`${v.place.key}|${cc}`)?.get(t) ?? null : null;
        const refAt = cc !== null ? ref.get(`${v.place.key}|${cc}`) : undefined;
        const listedJson = listed && listed.length > 1
          ? JSON.stringify(listed.map((a) => ({ translit: a, hafs: refAt !== undefined && L.normTranslit(a) === L.normTranslit(refAt) }))) : null;
        insR2.run(v.id, tIds.get(t), r.taysir ? 1 : 0, r.kfArabic ?? null, r.compared ?? null, listedJson, r.qf ?? null);
      }
    }
    const setM = q.prepare("INSERT INTO corpus_meta (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value");
    setM.run("readings_built", new Date().toISOString());
    setM.run("readings_status", "draft");
    setM.run("readings_reconstruction_check", RECON_CHECK);
    setM.run("readings_sources", "at-Taysīr (ad-Dānī), seven readers and fourteen transmitters, from Corpus Coranicum via github.com/arnizamani/corpus_coranicum_variants_dataset (data: CC BY-SA 4.0); King Fahd Complex (KFGQPC) Qur'an texts of " +
      L.TEXTS.filter((T) => T.id !== "hafs").map((T) => T.taysir.match(/\((.*)\)$/)[1]).join(", ") + " (and its Ḥafṣ text as the control)" +
      (QF_ON ? `; checked against quran.com's qirāʾāt data (Quran Foundation API, downloaded ${String(qfDownloaded ?? "").slice(0, 10)}), which adds no reading here` : ""));
    if (QF_CHECK) setM.run("readings_qf_check", QF_CHECK); else q.exec("DELETE FROM corpus_meta WHERE key = 'readings_qf_check'");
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
  const nW = q.prepare("SELECT count(*) AS n FROM reading_verses").get().n;
  const t2 = new DatabaseSync(L.TEST, { readOnly: true });
  const tV = t2.prepare("SELECT count(*) AS n FROM reading_variant").get().n, tR = t2.prepare("SELECT count(*) AS n FROM reading_variant_reader").get().n;
  t2.close();
  const fk = q.prepare("PRAGMA foreign_key_check").all();
  const ic = q.prepare("PRAGMA integrity_check").all().map((r) => Object.values(r)[0]).join("; ");
  const changed = [...before].filter(([t, n0]) => q.prepare(`SELECT count(*) AS n FROM "${t}"`).get().n !== n0);
  console.log(`\n--into-corpus: written to ${L.QURAN}`);
  console.log(`  reading_transmitters ${nT}, reading_variants ${n(nV)} (test db ${n(tV)}), reading_variant_readers ${n(nR)} (test db ${n(tR)}), reading_verses ${n(nW)} (built ${n(verseRows.length)})`);
  console.log(`  foreign_key_check: ${fk.length ? JSON.stringify(fk.slice(0, 5)) : "ok"}; integrity_check: ${ic}`);
  console.log(`  other tables' row counts unchanged by this write: ${changed.length ? "NO: " + changed.map(([t]) => t).join(", ") : "yes"} (${before.size} tables)`);
  console.log(`  corpus_meta: ${q.prepare("SELECT key || ' = ' || value AS kv FROM corpus_meta ORDER BY key").all().map((r) => r.kv).join(" | ")}`);
  q.close();
}
