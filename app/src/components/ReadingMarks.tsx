// The marks on a variant reading: everything about it that is not confirmed, in the server's own
// fixed words (READING_MARKS in corpus-core/src/readings.ts), so the Readings screen, the reader's
// Readings tab and the MCP say the same thing. Chips are small and muted, each with its full words
// as title and aria-label; what needs a word of Arabic (the Complex's printed word, the other
// listed readings) is one muted line under the row.

import { useState } from "react";
import type { ReadingMark, ReadingSummary, ReadingVariant } from "../api/types";
import { markTitle } from "../lib/readings";

export function MarkChip({ m, text }: { m: ReadingMark; text?: string }) {
  const t = markTitle(m);
  return <span className={`rdg-mark rdg-mark-${m.group}`} title={t} aria-label={t}>{text ?? m.short}</span>;
}

/** The marks about the Arabic, the sources and the comparison with the printed text. */
export function NoteMarks({ v }: { v: Pick<ReadingVariant, "marks"> }) {
  const ms = v.marks.filter((m) => m.group === "arabic" || m.group === "source" || m.id === "not-compared" || m.id === "qf-otherwise" || m.id === "alternatives");
  return <span className="rdg-marks">{ms.map((m) => <MarkChip key={m.id} m={m} />)}</span>;
}

/** How the effect was reached: by spelling, by a rule, reviewed (not found is the effect itself). */
export function EffectMarks({ v }: { v: Pick<ReadingVariant, "marks" | "decision"> }) {
  const ms = v.marks.filter((m) => m.id === "by-spelling" || m.id === "by-rule" || m.id === "reviewed");
  return <>{ms.map((m) => <MarkChip key={m.id} m={m} text={m.id === "reviewed" && v.decision ? `reviewed: ${v.decision}` : undefined} />)}</>;
}

/** The lines that need Arabic: the Complex's text reading otherwise (with his printed word), and a
 *  transmitter's other listed readings. */
export function MarkLines({ v }: { v: Pick<ReadingVariant, "marks" | "readers"> }) {
  const ts = v.readers.flatMap((g) => g.transmitters);
  const other = ts.filter((t) => t.compared === "otherwise");
  const listed = ts.filter((t) => t.listed);
  const lOther = v.marks.find((m) => m.id === "otherwise");
  const lAlt = v.marks.find((m) => m.id === "alternatives");
  if (!other.length && !listed.length) return null;
  return (
    <div className="rdg-mark-lines">
      {lOther && other.length > 0 && (
        <p className="rdg-mark-line">
          <span>{lOther.label}:</span>{" "}
          {other.map((t, i) => (
            <span key={t.id}>{i > 0 && "; "}{t.name} <span className="rdg-mark-ar" dir="rtl">{t.printed ?? "—"}</span></span>
          ))}
        </p>
      )}
      {lAlt && listed.map((t) => (
        <p key={t.id} className="rdg-mark-line">
          <span>{lAlt.label.replace(/ for him$/, "")} for {t.name}:</span>{" "}
          {t.listed!.map((l, i) => (
            <span key={i}>
              {i > 0 && " | "}
              {l.arabic && !l.hafs && <><span className="rdg-mark-ar" dir="rtl">{l.arabic}</span> </>}
              <span className="rdg-translit" dir="ltr">{l.translit}</span>{l.hafs && " (as Ḥafṣ)"}
            </span>
          ))}
        </p>
      ))}
    </div>
  );
}

/** "What the marks mean", behind a "more" control that opens in place, with how many readings carry each. */
export function MarksLegend({ summary }: { summary: ReadingSummary | null | undefined }) {
  const [open, setOpen] = useState(false);
  if (!summary?.unconfirmed) return null;
  return (
    <div className="rdg-legend">
      <button className="sp-link rdg-more" aria-expanded={open} aria-controls="rdg-legend-body" onClick={() => setOpen((o) => !o)}>
        What the marks mean {open ? "(less)" : "(more)"}
      </button>
      {open && (
        <div id="rdg-legend-body" className="rdg-legend-body">
          <p className="rdg-legend-intro">
            Each mark says what about a reading is not confirmed. The figure is how many readings carry it
            (with the pronunciation-only ones).
          </p>
          <ul className="rdg-legend-list">
            {summary.unconfirmed.readings.map((u) => (
              <li key={u.id}>
                <span className="rdg-legend-slot"><MarkChip m={{ id: u.id, group: "legend", short: u.short, label: u.label }} /></span>
                <span>{u.label}</span>
                <span className="rdg-legend-n">{u.all.toLocaleString()}</span>
              </li>
            ))}
          </ul>
          <p className="rdg-legend-intro">In a whole āyah read as another transmitter:</p>
          <ul className="rdg-legend-list">
            {summary.unconfirmed.ayahAs.map((u) => (
              <li key={u.id}><span className="rdg-legend-slot" /><span>{u.label}</span><span className="rdg-legend-n">{u.count.toLocaleString()}</span></li>
            ))}
          </ul>
        </div>
      )}
    </div>
  );
}
