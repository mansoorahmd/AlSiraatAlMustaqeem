// Readings: where the seven readers' fourteen transmitters read a word otherwise than our Ḥafṣ
// text (GET /corpus/readings). One row per reading: the place, our word beside the reading, the
// kind of difference, who reads it, and what a lookup in the Book found for the reading's word.
// It lists and counts; what a reading means is never said here. The tables are a draft under
// review, and the screen says so with the sources and their licence.
//
// Filters: kinds, effects and transmitters as chips in one grid (each with the count it would
// show), a root, a sūrah, and the pronunciation-only kinds (hidden by default, counted). A place
// opens the reader at that āyah with its Readings tab, and the reader offers the way back.

import { useEffect, useMemo, useState } from "react";
import { api } from "../api/client";
import { useAsync } from "../hooks/useAsync";
import { useAppDispatch, useAppState } from "../state/store";
import type { ReadingList, ReadingRow } from "../api/types";
import { KIND_LABEL, PRONUNCIATION_KINDS, effectText, readersText, readersTitle } from "../lib/readings";
import { EffectMarks, MarkLines, MarksLegend, NoteMarks } from "../components/ReadingMarks";

const PAGE = 60;
const n = (count: number, one: string, many: string) => `${count.toLocaleString()} ${count === 1 ? one : many}`;
const toggle = <T,>(s: Set<T>, v: T) => { const out = new Set(s); if (out.has(v)) out.delete(v); else out.add(v); return out; };

export function Readings() {
  const dispatch = useAppDispatch();
  const { readingsRoot } = useAppState();
  const [kinds, setKinds] = useState<Set<string>>(new Set());
  const [effects, setEffects] = useState<Set<string>>(new Set());
  const [ts, setTs] = useState<Set<number>>(new Set());
  const [root, setRoot] = useState("");
  const [rootQ, setRootQ] = useState("");
  const [chapter, setChapter] = useState<number | "">("");
  const [pron, setPron] = useState(false);
  const [list, setList] = useState<ReadingList | null>(null);
  const [items, setItems] = useState<ReadingRow[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const summary = useAsync(() => api.readingsSummary(), []);
  const chapters = useAsync(() => api.chapters(), []);

  // a root handed over from a root's page
  useEffect(() => {
    if (readingsRoot) {
      setRoot(readingsRoot); setRootQ(readingsRoot);
      dispatch({ type: "openReadings", root: null });
    }
  }, [readingsRoot, dispatch]);
  useEffect(() => {
    const t = setTimeout(() => setRootQ(root.trim()), 350);
    return () => clearTimeout(t);
  }, [root]);

  const query = useMemo(() => ({
    kinds: [...kinds], effects: [...effects], transmitters: [...ts],
    root: rootQ || undefined, chapter: chapter === "" ? undefined : chapter, pronunciation: pron,
  }), [kinds, effects, ts, rootQ, chapter, pron]);

  // a new filter starts from the first page
  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setError(null);
    api.readings({ ...query, limit: PAGE, offset: 0 }).then(
      (r) => { if (!cancelled) { setList(r); setItems(r.items); setLoading(false); } },
      (e: Error) => { if (!cancelled) { setError(e.message); setLoading(false); } },
    );
    return () => { cancelled = true; };
  }, [query]);

  const more = () => {
    if (loading) return;
    setLoading(true);
    api.readings({ ...query, limit: PAGE, offset: items.length }).then(
      (r) => { setItems((s) => [...s, ...r.items]); setLoading(false); },
      (e: Error) => { setError(e.message); setLoading(false); },
    );
  };

  const filtered = kinds.size > 0 || effects.size > 0 || ts.size > 0 || !!rootQ || chapter !== "";
  const clear = () => { setKinds(new Set()); setEffects(new Set()); setTs(new Set()); setRoot(""); setRootQ(""); setChapter(""); };
  // the pronunciation kinds are chips only while they are shown
  const kindChips = (list?.counts.kinds ?? []).filter((k) => pron || !k.pronunciation || kinds.has(k.id));
  const s = summary.data;
  const chapterCount = (id: number) => { const c = s?.chapters.find((x) => x.chapter === id); return c ? (pron ? c.all : c.count) : null; };

  return (
    <div className="sheet sp rdg">
      <header className="home-head">
        <h1>Readings</h1>
        <p className="subtitle">
          Where the seven readers' fourteen transmitters read a word otherwise than our Ḥafṣ text: each
          reading, the kind of difference, who reads it, and what a lookup in the Book found for its word.
        </p>
      </header>

      <p className="rdg-draft" role="note">
        <strong>A draft, still under review.</strong>{" "}
        {s?.sources && <>Sources: {s.sources}.</>}
        {s?.quranComCheck && <>{" "}{s.quranComCheck}</>}
      </p>
      <MarksLegend summary={s} />

      {error && <p className="sp-error" role="alert">Couldn't load the readings: {error}</p>}

      <div className="rdg-filters" role="group" aria-label="Filter the readings">
        <span className="rdg-group-label" id="rdg-k">Kind of difference</span>
        {kindChips.map((k) => (
          <button
            key={k.id}
            className={`sp-kind rdg-chip${kinds.has(k.id) ? " active" : ""}${k.pronunciation ? " rdg-pron" : ""}`}
            aria-pressed={kinds.has(k.id)}
            disabled={k.count === 0 && !kinds.has(k.id)}
            onClick={() => setKinds((x) => toggle(x, k.id))}
          ><span className="rdg-chip-label">{KIND_LABEL[k.id] ?? k.label}</span><span className="sp-kind-n">{k.count.toLocaleString()}</span></button>
        ))}
        <span className="rdg-group-label">What the lookup found for the reading's word</span>
        {(list?.counts.effects ?? []).map((e) => (
          <button
            key={e.id}
            className={`sp-kind rdg-chip${effects.has(e.id) ? " active" : ""}`}
            aria-pressed={effects.has(e.id)}
            disabled={e.count === 0 && !effects.has(e.id)}
            onClick={() => setEffects((x) => toggle(x, e.id))}
          ><span className="rdg-chip-label">{e.label}</span><span className="sp-kind-n">{e.count.toLocaleString()}</span></button>
        ))}
        <span className="rdg-group-label">Who reads it</span>
        {(list?.counts.transmitters ?? []).map((t) => (
          <button
            key={t.id}
            className={`sp-kind rdg-chip${ts.has(t.id) ? " active" : ""}`}
            aria-pressed={ts.has(t.id)}
            title={`${t.transmitter}, transmitting from ${t.reader}${t.hasText ? "" : " (no King Fahd Complex text of this transmission)"}`}
            disabled={t.count === 0 && !ts.has(t.id)}
            onClick={() => setTs((x) => toggle(x, t.id))}
          ><span className="rdg-chip-label">{t.transmitter} <span className="rdg-chip-sub">{t.reader}</span></span><span className="sp-kind-n">{t.count.toLocaleString()}</span></button>
        ))}
      </div>

      <div className="rdg-fields">
        <div className="sp-field">
          <label htmlFor="rdg-root">Root of our word</label>
          <input id="rdg-root" className="sp-input" dir="rtl" placeholder="م ل ك" value={root} onChange={(e) => setRoot(e.target.value)} />
        </div>
        <div className="sp-field">
          <label htmlFor="rdg-surah">Sūrah</label>
          <select id="rdg-surah" className="sp-input rdg-select" dir="ltr" value={chapter} onChange={(e) => setChapter(e.target.value === "" ? "" : Number(e.target.value))}>
            <option value="">Every sūrah</option>
            {(chapters.data ?? []).map((c) => {
              const k = chapterCount(c.id);
              return <option key={c.id} value={c.id}>{c.id}. {c.name_simple}{k !== null ? ` (${k})` : ""}</option>;
            })}
          </select>
        </div>
        <div className="sp-field">
          <span className="sp-label">Pronunciation only</span>
          <button className={`sp-kind rdg-chip${pron ? " active" : ""}`} aria-pressed={pron} onClick={() => setPron((p) => !p)}>
            <span className="rdg-chip-label">{pron ? "Shown" : "Show pronunciation"}</span>
            {!pron && list && <span className="sp-kind-n">{list.hidden.toLocaleString()} hidden</span>}
          </button>
        </div>
      </div>

      {list && (
        <p className="search-count">
          {list.total === 0 ? "No reading matches." : n(list.total, "reading", "readings")}
          {filtered && <> · <button className="sp-link" onClick={clear}>Clear the filters</button></>}
        </p>
      )}
      {list && !pron && list.hidden > 0 && (
        <p className="sp-hidden">
          {n(list.hidden, "reading", "readings")} that differ only in pronunciation (a lengthened pronoun, imāla,
          where words join, ishmām) {list.hidden === 1 ? "is" : "are"} not shown.{" "}
          <button className="sp-link" onClick={() => setPron(true)}>Show them</button>
        </p>
      )}

      {items.length > 0 && (
        <div className="rdg-head" aria-hidden="true">
          <span>Place</span><span>Ḥafṣ · the reading</span><span>Kind</span><span>Who reads it</span><span>What the lookup found</span><span>Not confirmed</span>
        </div>
      )}
      <ul className="rdg-list">
        {items.map((r) => <Row key={r.id} r={r} />)}
      </ul>

      {loading && <p className="loading">Loading…</p>}
      {!loading && list && items.length < list.total && (
        <div className="sp-more">
          <button className="ctl sp-secondary" onClick={more}>Show {Math.min(PAGE, list.total - items.length)} more</button>
        </div>
      )}
    </div>
  );
}

function Row({ r }: { r: ReadingRow }) {
  const dispatch = useAppDispatch();
  const place = `${r.verseKey}:${r.words}`;
  return (
    <li className={`rdg-row${PRONUNCIATION_KINDS.has(r.kind) ? " rdg-row-pron" : ""}`}>
      <button
        className="chip rdg-place"
        title={`Read ${r.verseKey}, with its readings open`}
        onClick={() => dispatch({ type: "jumpToVerse", verseKey: r.verseKey, openLinks: "readings" })}
      >{place}</button>
      <div className="rdg-words" dir="rtl">
        <span className="rdg-ar rdg-hafs" title="Our Ḥafṣ text">{r.hafs}</span>
        <span className="rdg-arrow" aria-label="read as">←</span>
        {r.arabic || r.arabicSource === "omitted" || !r.translit
          ? <span className="rdg-ar rdg-var" title={r.translit ?? "a reading only a King Fahd Complex text shows"}>{r.arabic ?? (r.arabicSource === "omitted" ? "(the word is not read)" : "—")}</span>
          : <span className="rdg-translit rdg-var" dir="ltr" title="No Arabic: the transliteration could not be converted reliably">{r.translit}</span>}
      </div>
      <div className="rdg-kind">
        <span>{KIND_LABEL[r.kind] ?? r.kind}</span>
        {r.translit && <span className="rdg-translit" dir="ltr">{r.translit}</span>}
      </div>
      <div className="rdg-who" title={readersTitle(r.readers)}>{readersText(r.readers)}</div>
      <div className="rdg-effect">
        <span>{effectText(r)}</span>
        {r.effectLemma && r.effectBy === "lookup" && <span className="rdg-ar rdg-lemma" dir="rtl">{r.effectLemma}</span>}
        {r.foundPlace && r.effectBy === "lookup" && (
          <button
            className="sp-link rdg-found"
            title={`Read ${r.foundPlace.verseKey}, where the reading's word is written`}
            onClick={() => dispatch({ type: "jumpToVerse", verseKey: r.foundPlace!.verseKey, wordPosition: r.foundPlace!.word })}
          >found at {r.foundPlace.verseKey}</button>
        )}
        <EffectMarks v={r} />
      </div>
      <NoteMarks v={r} />
      <MarkLines v={r} />
    </li>
  );
}
