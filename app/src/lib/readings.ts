// The words the Readings screen and the reader's Readings tab use for a variant reading. They name
// what the corpus holds (who reads it, what kind of difference, what the lookup found) and never
// what a reading means.

import type { ReadingMark, ReadingReader, ReadingVariant } from "../api/types";

/** "Nāfiʿ (both) · Ibn Kaṯīr: al-Bazzī" — readers in transmitter order. */
export function readersText(readers: ReadingReader[]): string {
  return readers.map((g) => (g.both ? `${g.reader} (both)` : `${g.reader}: ${g.transmitters.map((t) => t.name).join(", ")}`)).join(" · ");
}

/** The transmitters by name, for a title. */
export function readersTitle(readers: ReadingReader[]): string {
  return readers.map((g) => `${g.reader}: ${g.transmitters.map((t) => t.name).join(" and ")}`).join("; ");
}

export const KIND_LABEL: Record<string, string> = {
  letters: "letters differ", vowels: "vowels or doubling", alif: "a long ā more or less",
  "hamza-added": "a hamza more", "hamza-dropped": "a hamza less",
  silah: "lengthened pronoun", imala: "imāla / taqlīl", connected: "where words join", ishmam: "ishmām / ikhtilās",
};
export const PRONUNCIATION_KINDS = new Set(["silah", "imala", "connected", "ishmam"]);

/** What the effect is, in a few words; how it was reached (by spelling, by a rule, reviewed) is a mark beside it. */
export function effectText(v: Pick<ReadingVariant, "effect" | "effectBy">): string {
  if (v.effectBy === "pronunciation") return "pronunciation only";
  switch (v.effect) {
    case "same-lemma": return "the same lemma";
    case "other-lemma": return "another lemma of the root";
    case "other-root": return "another root";
    default: return "not found in the Book";
  }
}

/** A mark's full words, for a title and an aria-label. */
export const markTitle = (m: ReadingMark) => (m.detail ? `${m.label}: ${m.detail}` : m.label);
