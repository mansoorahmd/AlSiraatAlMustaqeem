// Variant readings (qirāʾāt): every word the seven readers' fourteen transmitters read otherwise
// than our Ḥafṣ text, from the corpus tables reading_variants, reading_variant_readers and
// reading_transmitters (built by corpus-core/scripts/qiraat-build.mjs; CORPUS.md). This lists and
// counts readings, who reads each, and what a lookup in the corpus found for the reading's word.
// It never says what a reading means. The tables are a draft under review (corpus_meta
// readings_status); every answer carries that status.
//
// Built once in memory (both drivers run the same queries), then filtered and counted per request.

import type { CorpusDb } from "./corpus-db.js";
import { once } from "./corpus-db.js";

/** The kinds of difference, in the order a filter lists them. The last four are pronunciation
 *  only (the written word is the same); a list leaves them out unless asked. */
export const READING_KINDS = [
  { id: "letters", label: "letters differ", pronunciation: false },
  { id: "vowels", label: "vowels or doubling differ", pronunciation: false },
  { id: "alif", label: "a long ā more or less", pronunciation: false },
  { id: "hamza-added", label: "a hamza more", pronunciation: false },
  { id: "hamza-dropped", label: "a hamza less", pronunciation: false },
  { id: "silah", label: "a lengthened pronoun (ṣila)", pronunciation: true },
  { id: "imala", label: "imāla or taqlīl", pronunciation: true },
  { id: "connected", label: "where words join", pronunciation: true },
  { id: "ishmam", label: "ishmām or ikhtilās", pronunciation: true },
] as const;
/** What the lookup found for the reading's word in our corpus (a pointer, not a finding). */
export const READING_EFFECTS = [
  { id: "same-lemma", label: "the same lemma" },
  { id: "other-lemma", label: "another lemma of the root" },
  { id: "other-root", label: "another root" },
  { id: "undecided", label: "not found in the Book" },
] as const;
const PRONUNCIATION = new Set<string>(READING_KINDS.filter((k) => k.pronunciation).map((k) => k.id));
const KIND_IDS = new Set<string>(READING_KINDS.map((k) => k.id));
const EFFECT_IDS = new Set<string>(READING_EFFECTS.map((e) => e.id));

export interface ReadingTransmitter {
  id: number; reader: string; transmitter: string; hasText: boolean;
  /** the King Fahd Complex text of this transmission ('warsh', 'qaloon', …, 'hafs'), which names its font; null without one */
  kfgqpcText: string | null;
}

/** What a reconstructed āyah is: the short form first, then the dataset's own disclaimer in full. */
export const RECONSTRUCTION_NOTE =
  "Rebuilt word by word from the at-Taysīr dataset, not a printed text. Lengthening, softened hamzas and other sounds the transliteration does not show are missing.";
export const RECONSTRUCTION_MORE =
  "The at-Taysīr dataset (Corpus Coranicum, via github.com/arnizamani/corpus_coranicum_variants_dataset) gives each transmitter's reading word by word in " +
  "transliteration; where it is the reference reading the word is our Ḥafṣ word, elsewhere the transliteration is turned into Arabic. Per the dataset's " +
  "own note, madd variations (vowel lengthening), hamza tashīl (softening) and other phonetic variations that may not be represented in the " +
  "transliteration are not in the data.";

/** Everything the readings show that is not confirmed, in one vocabulary: `short` for a chip,
 *  `label` for its title and for a line. The app and the MCP show these words as they are. */
export const READING_MARKS = {
  converted: { group: "arabic", short: "converted", label: "Arabic converted, not confirmed by a printed text" },
  "no-arabic": { group: "arabic", short: "no Arabic", label: "No Arabic: the transliteration could not be converted reliably" },
  "taysir-only": { group: "source", short: "at-Taysīr only", label: "At-Taysīr only: no printed text of the Complex shows this reading" },
  "kfgqpc-only": { group: "source", short: "the Complex's text only", label: "The Complex's text only: at-Taysīr does not list this reading" },
  otherwise: { group: "comparison", short: "reads otherwise", label: "The Complex's text reads otherwise" },
  "not-compared": { group: "comparison", short: "not compared", label: "Not compared with the Complex's text: the two cannot be matched here" },
  "qf-otherwise": { group: "comparison", short: "quran.com differs", label: "Quran.com's data gives him another reading here" },
  "by-spelling": { group: "effect", short: "by spelling", label: "Matched by spelling elsewhere in the Book, not checked in context" },
  "by-rule": { group: "effect", short: "by a rule", label: "By a rule, not by a lookup" },
  "not-found": { group: "effect", short: "not found", label: "Not found in the Book" },
  reviewed: { group: "effect", short: "reviewed", label: "Reviewed" },
  alternatives: { group: "alternatives", short: "more than one reading", label: "More than one reading listed for him" },
  unpaired: { group: "pairing", short: "not paired", label: "Not matched word for word with our text" },
  "no-words": { group: "pairing", short: "no words", label: "This printed text has no words of this āyah" },
  unlit: { group: "pairing", short: "not lit", label: "This āyah's text and its grammar number the words differently, so no word is lit" },
} as const;
export type ReadingMarkId = keyof typeof READING_MARKS;
export interface ReadingMark { id: ReadingMarkId; group: string; short: string; label: string; detail?: string }
const mark = (id: ReadingMarkId, detail?: string): ReadingMark => ({ id, ...READING_MARKS[id], ...(detail ? { detail } : {}) });

/** A reading at-Taysīr lists for a transmitter where it lists more than one. */
export interface ListedReading { translit: string; /** it is the reference (our Ḥafṣ) reading */ hafs: boolean; /** its Arabic where shown */ arabic: string | null }

/** One āyah as one transmitter reads it. */
export interface AyahAs {
  verseKey: string;
  status: string | null;
  transmitter: ReadingTransmitter;
  /** 'printed' (the King Fahd Complex text, exactly as printed) | 'reconstructed' (from the at-Taysīr dataset) | 'hafs' (our text) */
  basis: "printed" | "reconstructed" | "hafs";
  /** null where the printed text has no word of this āyah (its count does not make the basmala an āyah) */
  text: string | null;
  /** the text's words, as `text` splits on spaces; `differs`, `alternatives` and `theirBreaks` count in them from 1 */
  words: string[];
  /** printed: his own āyah number(s) for these words */
  theirVerses: string | null;
  /** printed: where one of his āyāt ends inside ours: after word `after` ends his āyah `verseKey` */
  theirBreaks: { after: number; verseKey: string }[];
  differs: number[];
  /** reconstructed: words whose Arabic is converted from the transliteration, no printed text confirming it */
  converted: number[];
  /** reconstructed: words given in transliteration, no plausible Arabic having been made (`words` holds the transliteration) */
  unconverted: number[];
  /** printed: words in a stretch the pairing with our text could not match */
  unpaired: number[];
  /** reconstructed: words for which the dataset lists more than one reading for him (the first is given), with all of them */
  alternatives: { word: number; listed: ListedReading[] }[];
  note: string | null;
  /** what in this āyah is not confirmed, one line each, in READING_MARKS' words */
  marks: ReadingMark[];
  /** reconstructed: what a reconstruction is (short), the dataset's full note, and how the method fares against the printed texts */
  reconstruction: { note: string; more: string; check: string | null } | null;
}
/** One transmitter of a reading: his own printed word and how it stands to the reading, and every
 *  reading at-Taysīr lists for him here when it lists more than one. */
export interface ReadingTransmitterOf {
  id: number; name: string;
  /** 1: at-Taysīr gives him this reading (false: only his printed text shows it) */
  taysir: boolean;
  /** his word here as the Complex prints it (null: no text of his) */
  printed: string | null;
  /** 'agrees' | 'otherwise' | 'not-compared' | null (no text of his, or the row is his text's own reading) */
  compared: "agrees" | "otherwise" | "not-compared" | null;
  /** quran.com's data (a third witness; it adds no reading): it gives him this reading ('agrees'), its
   *  Ḥafṣ reading ('as-hafs') or another of its readings ('otherwise'); 'not-compared' where it lists
   *  the word and the reading cannot be told from its own; null where it does not list this reading */
  quranCom: "agrees" | "as-hafs" | "otherwise" | "not-compared" | null;
  listed: ListedReading[] | null;
}
/** One reader and those of his two transmitters who read it; `both` when both do. */
export interface ReadingReader { reader: string; transmitters: ReadingTransmitterOf[]; both: boolean }
export interface ReadingStatus {
  /** 'draft' until the review is done; null when the corpus does not say */
  status: string | null;
  built: string | null;
  /** the two sources and the at-Taysīr data's licence */
  sources: string | null;
  /** how a reconstruction fares, measured against the seven printed transmissions */
  reconstructionCheck: string | null;
  /** what the check against quran.com's data found, in a sentence; null when the corpus was built without it */
  quranComCheck: string | null;
}
export interface ReadingVariant {
  id: number;
  /** at-Taysīr's transliteration; null for a reading only a King Fahd Complex text shows */
  translit: string | null;
  arabic: string | null;
  /** 'kfgqpc:<text>' (as printed) | 'converted' (made from our word and the transliteration) | 'omitted' */
  arabicSource: string | null;
  /** which source shows it: 'taysir' | 'kfgqpc' | 'both' */
  source: string;
  kind: string;
  effect: string;
  effectLemma: string | null;
  effectRoot: string | null;
  /** where the lookup found the word ('word 114:2:1', 'stem 3:45:2'), the rule, or why not */
  effectFoundAt: string | null;
  /** the place it names, when it names one */
  foundPlace: { verseKey: string; word: number } | null;
  /** 'lookup' | 'rule' | 'pronunciation' | null (undecided) */
  effectBy: string | null;
  /** the most sources that give one transmitter the reading (at-Taysīr, his own printed text,
   *  quran.com's data): 'three-sources' | 'two-sources' | 'one-source' */
  checked: string;
  decision: string | null;
  decisionNote: string | null;
  readers: ReadingReader[];
  /** what in this reading is not confirmed (and how its effect was reached), in READING_MARKS' words */
  marks: ReadingMark[];
}
/** A variant with its place: everything a list row needs. */
export interface ReadingRow extends ReadingVariant {
  verseKey: string;
  /** our word number; null where the reading spans two of our words (then `words` is "21+22") */
  word: number | null;
  words: string;
  /** our Ḥafṣ word(s) at the place, and its lemma and root */
  hafs: string;
  hafsLemma: string | null;
  hafsRoot: string | null;
}
export interface ReadingCount { id: string; label: string; count: number }
export interface ReadingList {
  status: string | null;
  total: number;
  /** pronunciation-only readings left out (ask pronunciation=1, or name the kind) */
  hidden: number;
  offset: number;
  limit: number;
  items: ReadingRow[];
  /** each count within the other filters, so a chip says how many it would show */
  counts: {
    kinds: (ReadingCount & { pronunciation: boolean })[];
    effects: ReadingCount[];
    transmitters: (ReadingTransmitter & { count: number })[];
  };
}
export interface ReadingListQuery {
  kinds?: string[]; effects?: string[]; transmitters?: number[];
  /** the Ḥafṣ word's root, Arabic letters (spaced or not) or Buckwalter */
  root?: string;
  chapter?: number;
  /** one āyah key */
  q?: string;
  pronunciation?: boolean;
  limit?: number; offset?: number;
}
export interface AyahReadings {
  verseKey: string;
  status: string | null;
  /** readings at this āyah (pronunciation-only ones included) */
  total: number;
  /** how many words the grammar counts in this āyah: a word is lit by its number only where the
   *  displayed text has as many (in 2:181, 8:6, 13:37 and 37:130 the text has one more) */
  wordCount: number;
  words: { word: number | null; words: string; hafs: string; hafsLemma: string | null; hafsRoot: string | null; variants: ReadingVariant[] }[];
}
export interface ReadingSummary extends ReadingStatus {
  /** every reading, and of them the pronunciation-only ones */
  total: number;
  pronunciation: number;
  transmitters: (ReadingTransmitter & { count: number; all: number })[];
  kinds: (ReadingCount & { pronunciation: boolean })[];
  /** `count`: without the pronunciation-only readings (what a list shows by default); `all`: with */
  effects: (ReadingCount & { all: number })[];
  effectBy: { id: string; count: number; all: number }[];
  chapters: { chapter: number; count: number; all: number }[];
  /** how much is not confirmed: readings carrying each mark (`count` without the pronunciation-only
   *  kinds, `all` with), and in the whole-āyah readings the words and āyāt of each kind */
  unconfirmed: {
    readings: { id: ReadingMarkId; short: string; label: string; count: number; all: number }[];
    ayahAs: { id: string; label: string; count: number }[];
  };
}

export class ReadingQueryError extends Error {}

const VERSE_KEY = /^\d{1,3}:\d{1,3}$/;
const FOUND = /^(?:word|stem) (\d{1,3}:\d{1,3}):(\d{1,3})$/;
const chapterOf = (vk: string) => Number(vk.slice(0, vk.indexOf(":")));
const bare = (s: string) => s.replace(/[\s ]+/g, "");

interface Rec extends ReadingRow { chapter: number; tids: number[]; rootBw: string | null; rootKey: string | null }
const ints = (s: string | null) => (s ? s.split(",").filter(Boolean).map(Number) : []);
const tnorm = (s: string) => s.normalize("NFC").toLowerCase().replace(/\s+/g, " ").trim();

export class ReadingIndex {
  private rows: Rec[] = [];
  private byVerse = new Map<string, Rec[]>();
  private wordCount = new Map<string, number>();
  private ayahAsCounts: { id: string; label: string; count: number }[] = [];
  private transmitters: ReadingTransmitter[] = [];
  private meta: ReadingStatus = { status: null, built: null, sources: null, reconstructionCheck: null, quranComCheck: null };
  readonly build: () => Promise<void>;

  constructor(private db: CorpusDb) {
    this.build = once(() => this.load());
  }

  private async load(): Promise<void> {
    const ts = await this.db.query<{ id: number; reader: string; transmitter: string; has_text: number; kfgqpc_text: string | null }>(
      "SELECT id, reader, transmitter, has_text, kfgqpc_text FROM reading_transmitters ORDER BY id");
    this.transmitters = ts.map((t) => ({
      id: Number(t.id), reader: t.reader, transmitter: t.transmitter, hasText: Number(t.has_text) === 1, kfgqpcText: t.kfgqpc_text ?? null,
    }));
    const tById = new Map(this.transmitters.map((t) => [t.id, t]));
    const perReader = new Map<string, number>();
    for (const t of this.transmitters) perReader.set(t.reader, (perReader.get(t.reader) ?? 0) + 1);

    const vs = await this.db.query<{
      id: number; verse_key: string; word_position: number | null; word_positions: string; variant_arabic: string | null;
      variant_translit: string | null; arabic_source: string | null; source: string; kind: string; effect: string;
      effect_lemma: string | null; effect_root: string | null; effect_found_at: string | null; effect_by: string | null;
      checked: string; decision: string | null; decision_note: string | null;
    }>(`SELECT id, verse_key, word_position, word_positions, variant_arabic, variant_translit, arabic_source, source, kind,
               effect, effect_lemma, effect_root, effect_found_at, effect_by, checked, decision, decision_note
          FROM reading_variants ORDER BY id`);
    type RR = { tid: number; taysir: boolean; printed: string | null; compared: ReadingTransmitterOf["compared"]; quranCom: ReadingTransmitterOf["quranCom"]; listed: { translit: string; hafs: boolean }[] | null };
    const readers = new Map<number, RR[]>();
    for (const r of await this.db.query<{ variant_id: number; transmitter_id: number; taysir: number; kfgqpc_arabic: string | null; compared: string | null; listed: string | null; qf: string | null }>(
      "SELECT variant_id, transmitter_id, taysir, kfgqpc_arabic, compared, listed, qf FROM reading_variant_readers ORDER BY variant_id, transmitter_id")) {
      const v = Number(r.variant_id);
      (readers.get(v) ?? readers.set(v, []).get(v)!).push({
        tid: Number(r.transmitter_id), taysir: Number(r.taysir) === 1, printed: r.kfgqpc_arabic ?? null,
        compared: (r.compared as RR["compared"]) ?? null, quranCom: (r.qf as RR["quranCom"]) ?? null,
        listed: r.listed ? JSON.parse(r.listed) : null,
      });
    }

    // our Ḥafṣ word at each place: its segments joined, and the stem's lemma and root
    const need = new Set<string>();
    for (const v of vs) for (const p of String(v.word_positions).split("+")) need.add(`${v.verse_key}#${p}`);
    const words = new Map<string, { text: string; lemma: string | null; root: string | null; rootBw: string | null }>();
    for (const s of await this.db.query<{ verse_key: string; word_position: number; segment_type: string; form_arabic: string | null;
      lemma_arabic: string | null; root_arabic: string | null; root_buckwalter: string | null }>(
      `SELECT verse_key, word_position, segment_type, form_arabic, lemma_arabic, root_arabic, root_buckwalter
         FROM word_segments ORDER BY verse_key, word_position, segment_number`)) {
      const k = `${s.verse_key}#${s.word_position}`;
      if ((this.wordCount.get(s.verse_key) ?? 0) < Number(s.word_position)) this.wordCount.set(s.verse_key, Number(s.word_position));
      if (!need.has(k)) continue;
      let w = words.get(k);
      if (!w) { w = { text: "", lemma: null, root: null, rootBw: null }; words.set(k, w); }
      w.text += s.form_arabic ?? "";
      if (s.segment_type === "STEM" && !w.lemma) { w.lemma = s.lemma_arabic; w.root = s.root_arabic; w.rootBw = s.root_buckwalter; }
    }

    // the Arabic of each reading at a place, by its transliteration (to show a transmitter's other listed readings)
    const arabicAt = new Map<string, string | null>();
    for (const v of vs) if (v.variant_translit) arabicAt.set(`${v.verse_key}|${v.word_positions}|${tnorm(v.variant_translit)}`, v.variant_arabic);
    for (const v of vs) {
      const rrs = readers.get(Number(v.id)) ?? [];
      const tids = rrs.map((x) => x.tid);
      const groups: ReadingReader[] = [];
      for (const rr of rrs) {
        const t = tById.get(rr.tid);
        if (!t) continue;
        let g = groups.find((x) => x.reader === t.reader);
        if (!g) { g = { reader: t.reader, transmitters: [], both: false }; groups.push(g); }
        g.transmitters.push({
          id: rr.tid, name: t.transmitter, taysir: rr.taysir, printed: rr.printed, compared: rr.compared, quranCom: rr.quranCom,
          listed: rr.listed ? rr.listed.map((l) => ({ ...l, arabic: l.hafs ? null : arabicAt.get(`${v.verse_key}|${v.word_positions}|${tnorm(l.translit)}`) ?? null })) : null,
        });
      }
      for (const g of groups) g.both = g.transmitters.length === (perReader.get(g.reader) ?? 0);
      const positions = String(v.word_positions).split("+");
      const ws = positions.map((p) => words.get(`${v.verse_key}#${p}`));
      const first = ws[0];
      const found = v.effect_found_at ? FOUND.exec(v.effect_found_at) : null;
      const rec: Rec = {
        id: Number(v.id), verseKey: v.verse_key, word: v.word_position === null ? null : Number(v.word_position),
        words: String(v.word_positions),
        hafs: ws.map((w) => w?.text ?? "").join(" "),
        hafsLemma: ws.length === 1 ? first?.lemma ?? null : null,
        hafsRoot: ws.length === 1 ? first?.root ?? null : null,
        translit: v.variant_translit, arabic: v.variant_arabic, arabicSource: v.arabic_source, source: v.source,
        kind: v.kind, effect: v.effect, effectLemma: v.effect_lemma, effectRoot: v.effect_root,
        effectFoundAt: v.effect_found_at, foundPlace: found ? { verseKey: found[1]!, word: Number(found[2]) } : null,
        effectBy: v.effect_by, checked: v.checked, decision: v.decision, decisionNote: v.decision_note,
        readers: groups, marks: [],
        chapter: chapterOf(v.verse_key), tids,
        rootBw: ws.length === 1 ? first?.rootBw ?? null : null,
        rootKey: ws.length === 1 && first?.root ? bare(first.root) : null,
      };
      rec.marks = ReadingIndex.marksOf(rec);
      this.rows.push(rec);
      (this.byVerse.get(rec.verseKey) ?? this.byVerse.set(rec.verseKey, []).get(rec.verseKey)!).push(rec);
    }

    // the whole-āyah readings: how many words and āyāt of each unconfirmed kind
    const av = await this.db.query<{ basis: string; text: string | null; converted: string | null; unconverted: string | null; unpaired: string | null; alternatives: string | null }>(
      "SELECT basis, text, converted, unconverted, unpaired, alternatives FROM reading_verses");
    let conv = 0, unconv = 0, unpaired = 0, alts = 0, noWords = 0;
    for (const r of av) {
      conv += ints(r.converted).length; unconv += ints(r.unconverted).length; unpaired += ints(r.unpaired).length;
      alts += r.alternatives ? (JSON.parse(r.alternatives) as unknown[]).length : 0;
      if (r.basis === "printed" && r.text === null) noWords++;
    }
    let unlit = 0;
    for (const v of await this.db.query<{ verse_key: string; text_uthmani: string }>("SELECT verse_key, text_uthmani FROM verses")) {
      const n = v.text_uthmani.split(/\s+/).filter((w) => /[\u0621-\u063A\u0641-\u064A\u0671]/.test(w)).length;
      if (n !== (this.wordCount.get(v.verse_key) ?? n)) unlit++;
    }
    this.ayahAsCounts = [
      { id: "converted", label: `reconstructed words: ${READING_MARKS.converted.label}`, count: conv },
      { id: "no-arabic", label: `reconstructed words: ${READING_MARKS["no-arabic"].label}`, count: unconv },
      { id: "alternatives", label: `reconstructed words: ${READING_MARKS.alternatives.label}`, count: alts },
      { id: "unpaired", label: `printed words: ${READING_MARKS.unpaired.label}`, count: unpaired },
      { id: "no-words", label: `printed āyāt: ${READING_MARKS["no-words"].label}`, count: noWords },
      { id: "unlit", label: `āyāt: ${READING_MARKS.unlit.label}`, count: unlit },
    ];

    // the readings_* keys of corpus_meta (an older corpus may have no corpus_meta at all)
    try {
      const m = new Map((await this.db.query<{ key: string; value: string }>("SELECT key, value FROM corpus_meta ORDER BY key"))
        .map((r) => [r.key, r.value]));
      this.meta = {
        status: m.get("readings_status") ?? null, built: m.get("readings_built") ?? null, sources: m.get("readings_sources") ?? null,
        reconstructionCheck: m.get("readings_reconstruction_check") ?? null,
        quranComCheck: m.get("readings_qf_check") ?? null,
      };
    } catch {
      this.meta = { status: null, built: null, sources: null, reconstructionCheck: null, quranComCheck: null };
    }
  }

  /** What in one reading is not confirmed, and how its effect was reached. */
  private static marksOf(r: Rec): ReadingMark[] {
    const m: ReadingMark[] = [];
    if (r.arabicSource === "converted") m.push(mark("converted"));
    else if (!r.arabic && r.translit && r.arabicSource !== "omitted") m.push(mark("no-arabic"));
    if (r.source === "taysir") m.push(mark("taysir-only"));
    else if (r.source === "kfgqpc") m.push(mark("kfgqpc-only"));
    const ts = r.readers.flatMap((g) => g.transmitters);
    const other = ts.filter((t) => t.compared === "otherwise");
    if (other.length) m.push(mark("otherwise", other.map((t) => `${t.name}: ${t.printed ?? "—"}`).join("; ")));
    const nc = ts.filter((t) => t.compared === "not-compared");
    if (nc.length) m.push(mark("not-compared", nc.map((t) => t.name).join(", ")));
    const qf = ts.filter((t) => t.quranCom === "as-hafs" || t.quranCom === "otherwise");
    if (qf.length) m.push(mark("qf-otherwise", qf.map((t) => `${t.name}: ${t.quranCom === "as-hafs" ? "as Ḥafṣ" : "another reading"}`).join("; ")));
    if (r.decision) m.push(mark("reviewed", r.decisionNote ? `${r.decision}: ${r.decisionNote}` : r.decision));
    if (r.effectBy === "rule") m.push(mark("by-rule", r.effectFoundAt ?? undefined));
    else if (r.effect === "undecided") m.push(mark("not-found"));
    else if (r.effectBy === "lookup") m.push(mark("by-spelling", r.effectFoundAt ?? undefined));
    const listed = ts.filter((t) => t.listed);
    if (listed.length) m.push(mark("alternatives", listed.map((t) => `${t.name}: ${t.listed!.map((l) => l.translit + (l.hafs ? " (as Ḥafṣ)" : "")).join(" | ")}`).join("; ")));
    return m;
  }

  private static row(r: Rec): ReadingRow {
    const { chapter: _c, tids: _t, rootBw: _b, rootKey: _k, ...out } = r;
    return out;
  }
  private static variant(r: Rec): ReadingVariant {
    const { verseKey: _v, word: _w, words: _ws, hafs: _h, hafsLemma: _l, hafsRoot: _r, ...out } = ReadingIndex.row(r);
    return out;
  }

  /** One āyah as one transmitter reads it: the printed text where the King Fahd Complex has one,
   *  else the reconstruction from the at-Taysīr dataset; for Ḥafṣ our own text. null when there is
   *  no such āyah or transmitter. */
  async verseAs(verseKey: string, transmitterId: number): Promise<AyahAs | null> {
    if (!VERSE_KEY.test(verseKey)) return null;
    await this.build();
    const t = this.transmitters.find((x) => x.id === transmitterId);
    if (!t || !(await this.db.one("SELECT 1 AS one FROM verses WHERE verse_key = ?", [verseKey]))) return null;
    if (t.kfgqpcText === "hafs") {
      const segs = await this.db.query<{ word_position: number; form_arabic: string | null }>(
        "SELECT word_position, form_arabic FROM word_segments WHERE verse_key = ? ORDER BY word_position, segment_number", [verseKey]);
      const ws: string[] = [];
      for (const s of segs) ws[Number(s.word_position) - 1] = (ws[Number(s.word_position) - 1] ?? "") + (s.form_arabic ?? "");
      const text = ws.join(" ");
      return { verseKey, status: this.meta.status, transmitter: t, basis: "hafs", text, words: text.split(/ +/).filter(Boolean),
        theirVerses: null, theirBreaks: [], differs: [], converted: [], unconverted: [], unpaired: [], alternatives: [], note: null, marks: [], reconstruction: null };
    }
    const r = await this.db.one<{ basis: string; text: string | null; their_verses: string | null; their_breaks: string | null;
      differs: string; alternatives: string | null; note: string | null; converted: string | null; unconverted: string | null; unpaired: string | null }>(
      "SELECT basis, text, their_verses, their_breaks, differs, alternatives, note, converted, unconverted, unpaired FROM reading_verses WHERE transmitter_id = ? AND verse_key = ?",
      [transmitterId, verseKey]);
    if (!r) return null;
    const basis = r.basis === "printed" ? "printed" : "reconstructed";
    // the Arabic of the readings at this āyah, by transliteration (for the other listed readings)
    const arabicOf = new Map((this.byVerse.get(verseKey) ?? []).filter((x) => x.translit).map((x) => [tnorm(x.translit!), x.arabic]));
    const alternatives = r.alternatives
      ? (JSON.parse(r.alternatives) as { word: number; listed: { translit: string; hafs: boolean }[] }[])
        .map((a) => ({ word: a.word, listed: a.listed.map((l) => ({ ...l, arabic: l.hafs ? null : arabicOf.get(tnorm(l.translit)) ?? null })) }))
      : [];
    const converted = ints(r.converted), unconverted = ints(r.unconverted), unpaired = ints(r.unpaired);
    const marks: ReadingMark[] = [];
    if (r.text === null) marks.push(mark("no-words"));
    if (converted.length) marks.push(mark("converted", `${converted.length} ${converted.length === 1 ? "word" : "words"}`));
    if (unconverted.length) marks.push(mark("no-arabic", `${unconverted.length} ${unconverted.length === 1 ? "word" : "words"}, shown in transliteration`));
    if (alternatives.length) marks.push(mark("alternatives", `${alternatives.length} ${alternatives.length === 1 ? "word" : "words"}; the first listed is given`));
    if (unpaired.length) marks.push(mark("unpaired", `${unpaired.length} ${unpaired.length === 1 ? "word" : "words"}`));
    return {
      verseKey, status: this.meta.status, transmitter: t, basis, text: r.text,
      words: r.text ? r.text.split(/ +/).filter(Boolean) : [],
      theirVerses: r.their_verses,
      theirBreaks: (r.their_breaks ?? "").split(",").filter(Boolean).map((b) => { const [a, k] = b.split("="); return { after: Number(a), verseKey: k! }; }),
      differs: ints(r.differs), converted, unconverted, unpaired, alternatives, note: r.note, marks,
      reconstruction: basis === "reconstructed" ? { note: RECONSTRUCTION_NOTE, more: RECONSTRUCTION_MORE, check: this.meta.reconstructionCheck } : null,
    };
  }

  /** The readings at one āyah, by word (`pos`: one word only). null when there is no such āyah. */
  async verse(verseKey: string, pos?: number): Promise<AyahReadings | null> {
    if (!VERSE_KEY.test(verseKey)) return null;
    const exists = await this.db.one("SELECT 1 AS one FROM verses WHERE verse_key = ?", [verseKey]);
    if (!exists) return null;
    await this.build();
    const rs = (this.byVerse.get(verseKey) ?? []).filter((r) => pos === undefined || r.words.split("+").map(Number).includes(pos));
    const words: AyahReadings["words"] = [];
    for (const r of rs) {
      let w = words.find((x) => x.words === r.words);
      if (!w) { w = { word: r.word, words: r.words, hafs: r.hafs, hafsLemma: r.hafsLemma, hafsRoot: r.hafsRoot, variants: [] }; words.push(w); }
      w.variants.push(ReadingIndex.variant(r));
    }
    words.sort((a, b) => Number(a.words.split("+")[0]) - Number(b.words.split("+")[0]));
    return { verseKey, status: this.meta.status, total: rs.length, wordCount: this.wordCount.get(verseKey) ?? 0, words };
  }

  /** Browse: filters, paged in Book order. Throws ReadingQueryError on a bad filter. */
  async list(q: ReadingListQuery = {}): Promise<ReadingList> {
    await this.build();
    const kinds = new Set(q.kinds ?? []);
    for (const k of kinds) if (!KIND_IDS.has(k)) throw new ReadingQueryError(`unknown kind "${k}" (kinds: ${[...KIND_IDS].join(", ")})`);
    const effects = new Set(q.effects ?? []);
    for (const e of effects) if (!EFFECT_IDS.has(e)) throw new ReadingQueryError(`unknown effect "${e}" (effects: ${[...EFFECT_IDS].join(", ")})`);
    const tids = new Set(q.transmitters ?? []);
    for (const t of tids) if (!this.transmitters.some((x) => x.id === t)) throw new ReadingQueryError(`unknown transmitter ${t} (1 to ${this.transmitters.length})`);
    if (q.chapter !== undefined && (q.chapter < 1 || q.chapter > 114)) throw new ReadingQueryError("chapter must be 1 to 114");
    if (q.q !== undefined && !VERSE_KEY.test(q.q)) throw new ReadingQueryError("q must be an āyah key, e.g. 2:255");
    const root = q.root ? bare(q.root) : "";

    // pronunciation-only kinds are shown when asked, or when the kind filter names them
    const showPron = !!q.pronunciation || [...kinds].some((k) => PRONUNCIATION.has(k));
    const place = (r: Rec) =>
      (q.chapter === undefined || r.chapter === q.chapter) && (q.q === undefined || r.verseKey === q.q) &&
      (!root || r.rootKey === root || r.rootBw === root);
    const byKind = (r: Rec) => !kinds.size || kinds.has(r.kind);
    const byEffect = (r: Rec) => !effects.size || effects.has(r.effect);
    const byT = (r: Rec) => !tids.size || r.tids.some((t) => tids.has(t));
    const pron = (r: Rec) => showPron || !PRONUNCIATION.has(r.kind);

    const items: Rec[] = [];
    let hidden = 0;
    const kindN = new Map<string, number>(), effectN = new Map<string, number>(), tN = new Map<number, number>();
    for (const r of this.rows) {
      if (!place(r)) continue;
      const k = byKind(r), e = byEffect(r), t = byT(r), p = pron(r);
      if (e && t) kindN.set(r.kind, (kindN.get(r.kind) ?? 0) + 1);
      if (k && t && p) effectN.set(r.effect, (effectN.get(r.effect) ?? 0) + 1);
      if (k && e && p) for (const id of r.tids) tN.set(id, (tN.get(id) ?? 0) + 1);
      if (k && e && t) { if (p) items.push(r); else hidden++; }
    }
    const offset = Math.max(0, Math.trunc(q.offset ?? 0));
    const limit = Math.min(500, Math.max(1, Math.trunc(q.limit ?? 50)));
    return {
      status: this.meta.status,
      total: items.length, hidden, offset, limit,
      items: items.slice(offset, offset + limit).map(ReadingIndex.row),
      counts: {
        kinds: READING_KINDS.map((k) => ({ id: k.id, label: k.label, pronunciation: k.pronunciation, count: kindN.get(k.id) ?? 0 })),
        effects: READING_EFFECTS.map((x) => ({ id: x.id, label: x.label, count: effectN.get(x.id) ?? 0 })),
        transmitters: this.transmitters.map((t) => ({ ...t, count: tN.get(t.id) ?? 0 })),
      },
    };
  }

  /** Counts by kind, effect, transmitter and sūrah, with the draft status and the sources. */
  async summary(): Promise<ReadingSummary> {
    await this.build();
    const kindN = new Map<string, number>();
    const eff = new Map<string, [number, number]>(), by = new Map<string, [number, number]>();
    const tN = new Map<number, [number, number]>(), chN = new Map<number, [number, number]>();
    const bump = <K>(m: Map<K, [number, number]>, k: K, real: boolean) => {
      const c = m.get(k) ?? [0, 0];
      if (real) c[0]++;
      c[1]++;
      m.set(k, c);
    };
    let pron = 0;
    const markN = new Map<ReadingMarkId, [number, number]>();
    for (const r of this.rows) {
      const real = !PRONUNCIATION.has(r.kind);
      if (!real) pron++;
      for (const id of new Set(r.marks.map((x) => x.id))) bump(markN, id, real);
      kindN.set(r.kind, (kindN.get(r.kind) ?? 0) + 1);
      bump(eff, r.effect, real);
      bump(by, r.effectBy ?? "none", real);
      for (const t of r.tids) bump(tN, t, real);
      bump(chN, r.chapter, real);
    }
    return {
      ...this.meta,
      total: this.rows.length,
      pronunciation: pron,
      transmitters: this.transmitters.map((t) => ({ ...t, count: tN.get(t.id)?.[0] ?? 0, all: tN.get(t.id)?.[1] ?? 0 })),
      kinds: READING_KINDS.map((k) => ({ id: k.id, label: k.label, pronunciation: k.pronunciation, count: kindN.get(k.id) ?? 0 })),
      effects: READING_EFFECTS.map((x) => ({ id: x.id, label: x.label, count: eff.get(x.id)?.[0] ?? 0, all: eff.get(x.id)?.[1] ?? 0 })),
      effectBy: ["lookup", "rule", "pronunciation", "none"].map((id) => ({ id, count: by.get(id)?.[0] ?? 0, all: by.get(id)?.[1] ?? 0 })),
      chapters: Array.from({ length: 114 }, (_, i) => ({ chapter: i + 1, count: chN.get(i + 1)?.[0] ?? 0, all: chN.get(i + 1)?.[1] ?? 0 })),
      unconfirmed: {
        readings: (["converted", "no-arabic", "taysir-only", "kfgqpc-only", "otherwise", "not-compared", "qf-otherwise", "by-spelling", "by-rule", "not-found", "reviewed", "alternatives"] as const)
          .map((id) => ({ id, short: READING_MARKS[id].short, label: READING_MARKS[id].label, count: markN.get(id)?.[0] ?? 0, all: markN.get(id)?.[1] ?? 0 })),
        ayahAs: this.ayahAsCounts,
      },
    };
  }
}
