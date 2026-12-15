// Variant readings (qirāʾāt) over quran.db: /verses/:key/readings, /readings, /readings/summary.
// They list and count; the checks below are facts of the tables, not judgements.

import { describe, it, expect, beforeAll } from "vitest";
import type { Hono } from "hono";
import { corpusTestApp } from "./corpus-app.js";
import type { AyahAs, AyahReadings, ReadingList, ReadingSummary } from "../src/readings.js";

let app: Hono;
const get = async <T>(p: string) => {
  const res = await app.request(`/corpus${p}`);
  return { status: res.status, body: (await res.json()) as T };
};
const names = (rs: { reader: string; transmitters: { name: string }[] }[]) =>
  rs.flatMap((r) => r.transmitters.map((t) => `${r.reader}/${t.name}`));

beforeAll(() => { app = corpusTestApp(); });

describe("an āyah's readings", () => {
  it("1:4 word 1: one reading, read by ten transmitters of five readers, not ʿĀṣim or al-Kisāʾī", async () => {
    const { status, body } = await get<AyahReadings>("/verses/1:4/readings");
    expect(status).toBe(200);
    expect(body.status).toBe("draft");
    expect(body.words).toHaveLength(1);
    const w = body.words[0]!;
    expect(w.word).toBe(1);
    expect(w.variants).toHaveLength(1);
    const v = w.variants[0]!;
    expect(v).toMatchObject({ translit: "maliki", kind: "alif", effect: "other-lemma", effectBy: "lookup", foundPlace: { verseKey: "114:2", word: 1 } });
    expect(v.readers.map((r) => r.reader)).toHaveLength(5);
    expect(v.readers.every((r) => r.both)).toBe(true);
    expect(names(v.readers).some((n) => /ʿĀṣim|Kisāʾī/.test(n))).toBe(false);
  });

  it("12:110 word 11 is read otherwise by Warš, Qālūn, al-Bazzī, Qunbul, ad-Dūrī and as-Sūsī", async () => {
    const { body } = await get<AyahReadings>("/verses/12:110/readings?pos=11");
    const all = body.words.flatMap((w) => w.variants.flatMap((v) => names(v.readers)));
    for (const t of ["Nāfiʿ/Warš", "Nāfiʿ/Qālūn", "Ibn Kaṯīr/al-Bazzī", "Ibn Kaṯīr/Qunbul", "Abū ʿAmr/ad-Dūrī", "Abū ʿAmr/as-Sūsī"]) expect(all).toContain(t);
    expect(body.words.every((w) => w.word === 11)).toBe(true);
  });

  it("says how many words the grammar counts, so the app lights a word only where the text agrees", async () => {
    expect((await get<AyahReadings>("/verses/1:4/readings")).body.wordCount).toBe(3);
    // the text of 2:181 writes بَعْدَ مَا as two words; the grammar counts one (13 words)
    expect((await get<AyahReadings>("/verses/2:181/readings")).body.wordCount).toBe(13);
  });

  it("an āyah with none says so; no such āyah is 404; a bad word number 422", async () => {
    const none = await get<AyahReadings>("/verses/1:1/readings");
    expect(none.status).toBe(200);
    expect(none.body.total).toBe(none.body.words.reduce((s, w) => s + w.variants.length, 0));
    expect((await get("/verses/999:1/readings")).status).toBe(404);
    expect((await get("/verses/1:4/readings?pos=0")).status).toBe(422);
  });
});

describe("the list", () => {
  it("leaves the pronunciation-only kinds out by default and counts them in `hidden`", async () => {
    const def = (await get<ReadingList>("/readings?limit=1")).body;
    const all = (await get<ReadingList>("/readings?limit=1&pronunciation=1")).body;
    expect(def.hidden).toBeGreaterThan(0);
    expect(def.total + def.hidden).toBe(all.total);
    expect(all.hidden).toBe(0);
    const pron = def.counts.kinds.filter((k) => k.pronunciation).reduce((s, k) => s + k.count, 0);
    expect(pron).toBe(def.hidden);
  });

  it("is in Book order, and pages without overlap", async () => {
    const a = (await get<ReadingList>("/readings?limit=50")).body.items;
    const b = (await get<ReadingList>("/readings?limit=50&offset=50")).body.items;
    expect(new Set([...a, ...b].map((r) => r.id)).size).toBe(100);
    const ids = [...a, ...b].map((r) => r.id);
    expect([...ids].sort((x, y) => x - y)).toEqual(ids);
  });

  it("filters by kind (several), effect, transmitter, sūrah, āyah and root; a named pronunciation kind is shown", async () => {
    const two = (await get<ReadingList>("/readings?kind=alif,hamza-added&limit=500")).body;
    expect(two.items.every((r) => r.kind === "alif" || r.kind === "hamza-added")).toBe(true);
    expect(two.total).toBe(two.counts.kinds.find((k) => k.id === "alif")!.count + two.counts.kinds.find((k) => k.id === "hamza-added")!.count);
    const imala = (await get<ReadingList>("/readings?kind=imala&limit=5")).body;
    expect(imala.total).toBeGreaterThan(0);
    expect(imala.hidden).toBe(0);
    const warsh = (await get<ReadingList>("/readings?transmitter=2&effect=undecided&limit=200")).body;
    expect(warsh.items.every((r) => r.effect === "undecided" && names(r.readers).includes("Nāfiʿ/Warš"))).toBe(true);
    const ch = (await get<ReadingList>("/readings?chapter=12&limit=500")).body;
    expect(ch.items.every((r) => r.verseKey.startsWith("12:"))).toBe(true);
    const ayah = (await get<ReadingList>("/readings?q=1:4")).body;
    expect(ayah.items.map((r) => r.verseKey)).toEqual(["1:4"]);
    // a root in Arabic, spaced or not, or in Buckwalter: the same rows
    const ids = async (root: string) => (await get<ReadingList>(`/readings?pronunciation=1&limit=500&root=${encodeURIComponent(root)}`)).body.items.map((r) => r.id);
    const mlk = await ids("ملك");
    expect(mlk.length).toBeGreaterThan(0);
    expect(await ids("م ل ك")).toEqual(mlk);
    expect(await ids("mlk")).toEqual(mlk);
  });

  it("the root nbA, lemma n~abiY~: Warš has a hamza-added reading at 75 words", async () => {
    const rows = (await get<ReadingList>("/readings?root=nbA&kind=hamza-added&transmitter=2&limit=500")).body.items;
    expect(rows.filter((r) => r.hafsLemma && r.hafsLemma.length > 0).length).toBeGreaterThanOrEqual(75);
  });

  it("refuses a bad filter with 422", async () => {
    for (const p of ["/readings?kind=nope", "/readings?effect=nope", "/readings?transmitter=99", "/readings?transmitter=x", "/readings?chapter=0", "/readings?chapter=x", "/readings?q=x"]) {
      expect((await get(p)).status, p).toBe(422);
    }
  });
});

describe("an āyah as one transmitter reads it", () => {
  const id = async (name: string) => (await get<ReadingSummary>("/readings/summary")).body.transmitters.find((t) => t.transmitter === name)!.id;

  it("printed: Warš's own text, his own āyah numbers, and where his āyah ends inside ours", async () => {
    const w = await id("Warš");
    const a = (await get<AyahAs>(`/verses/1:7/readings/as/${w}`)).body;
    expect(a).toMatchObject({ basis: "printed", theirVerses: "1:6-1:7", theirBreaks: [{ after: 4, verseKey: "1:6" }], reconstruction: null });
    expect(a.transmitter.kfgqpcText).toBe("warsh");
    // Warš does not count the basmala as an āyah: there is no printed word of 1:1
    const b = (await get<AyahAs>(`/verses/1:1/readings/as/${w}`)).body;
    expect(b.text).toBeNull();
    expect(b.words).toEqual([]);
  });

  it("printed: 12:110 as Qālūn lights word 11, the reading the list gives him", async () => {
    const a = (await get<AyahAs>(`/verses/12:110/readings/as/${await id("Qālūn")}`)).body;
    expect(a.differs).toContain(11);
    expect(a.words.length).toBeGreaterThan(10);
  });

  it("reconstructed: 1:4 as Ḫalaf takes the dataset's reading at word 1 and says what a reconstruction is", async () => {
    const a = (await get<AyahAs>(`/verses/1:4/readings/as/${await id("Ḫalaf")}`)).body;
    expect(a.basis).toBe("reconstructed");
    expect(a.differs).toEqual([1]);
    expect(a.theirVerses).toBeNull();
    expect(a.reconstruction!.note).toMatch(/not a printed text/);
    expect(a.reconstruction!.more).toMatch(/hamza tashīl/);
    expect(a.reconstruction!.check).toMatch(/word for word/);
    // al-Kisāʾī reads 1:4 as Ḥafṣ does: nothing differs
    expect((await get<AyahAs>(`/verses/1:4/readings/as/${await id("al-Laiṯ")}`)).body.differs).toEqual([]);
  });

  it("Ḥafṣ is our text; an unknown āyah or transmitter is 404, a bad id 422", async () => {
    const h = (await get<AyahAs>(`/verses/1:4/readings/as/${await id("Ḥafṣ")}`)).body;
    expect(h).toMatchObject({ basis: "hafs", differs: [] });
    expect(h.words).toHaveLength(3);
    expect((await get("/verses/999:1/readings/as/2")).status).toBe(404);
    expect((await get("/verses/1:4/readings/as/99")).status).toBe(404);
    expect((await get("/verses/1:4/readings/as/x")).status).toBe(422);
  });
});

describe("what is not confirmed is marked", () => {
  const id = async (name: string) => (await get<ReadingSummary>("/readings/summary")).body.transmitters.find((t) => t.transmitter === name)!.id;

  it("37:130 as Hišām: ʾāl yāsīna is a hamza with a long ā (ءَالْ), never أَا, and it is marked converted", async () => {
    const a = (await get<AyahAs>(`/verses/37:130/readings/as/${await id("Hišām")}`)).body;
    expect(a.words[2]).toBe("\u0621\u064E\u0627\u0644\u0652");
    expect(a.text).not.toMatch(/[\u0623\u0625][\u064B-\u0650]?\u0627(?![\u064B-\u0652\u0670])/);
    expect(a.converted).toEqual([3, 4]);
    expect(a.marks.map((m) => m.id)).toContain("converted");
  });

  it("a word with no reliable Arabic is left in transliteration and marked", async () => {
    const a = (await get<AyahAs>(`/verses/6:32/readings/as/${await id("Hišām")}`)).body;
    expect(a.unconverted).toEqual([7]);
    expect(a.words[6]).toMatch(/^[a-zʾʿāīū\u00A0-]+$/);
    expect(a.marks.find((m) => m.id === "no-arabic")!.label).toBe("No Arabic: the transliteration could not be converted reliably");
    const w = (await get<AyahReadings>("/verses/6:32/readings?pos=7")).body.words[0]!;
    const v = w.variants.find((x) => x.translit === "wa-la-dāru")!;
    expect(v.arabic).toBeNull();
    expect(v.marks.map((m) => m.id)).toContain("no-arabic");
  });

  it("the Complex's text reading otherwise is said with his printed word; one source names which", async () => {
    const w = (await get<AyahReadings>("/verses/22:45/readings?pos=1")).body.words[0]!;
    const v = w.variants.find((x) => x.marks.some((m) => m.id === "otherwise"))!;
    const m = v.marks.find((x) => x.id === "otherwise")!;
    expect(m.label).toBe("The Complex's text reads otherwise");
    expect(m.detail).toMatch(/al-Bazzī: /);
    const bz = v.readers.flatMap((g) => g.transmitters).find((t) => t.name === "al-Bazzī")!;
    expect(bz).toMatchObject({ compared: "otherwise", taysir: true });
    expect(bz.printed).toBeTruthy();
    expect(v.marks.map((x) => x.id)).toContain("taysir-only");
  });

  it("quran.com's data is a third witness: it agrees, or gives a transmitter another reading, and adds none", async () => {
    // 1:4 word 1: at-Taysīr, the printed texts and quran.com's data give the same ten transmitters the reading
    const v = (await get<AyahReadings>("/verses/1:4/readings?pos=1")).body.words[0]!.variants[0]!;
    const ts = v.readers.flatMap((g) => g.transmitters);
    expect(ts).toHaveLength(10);
    expect(ts.every((t) => t.quranCom === "agrees")).toBe(true);
    expect(v.checked).toBe("three-sources");
    expect(v.marks.map((m) => m.id)).not.toContain("qf-otherwise");
    // 2:124 word 3: at-Taysīr lists the reading for both of Ibn ʿĀmir's transmitters (7, 8); quran.com's data only for the first
    const w = (await get<AyahReadings>("/verses/2:124/readings?pos=3")).body.words[0]!;
    const r = w.variants.find((x) => x.readers.some((g) => g.transmitters.some((t) => t.id === 7)))!;
    const byId = new Map(r.readers.flatMap((g) => g.transmitters).map((t) => [t.id, t]));
    expect(byId.get(7)!.quranCom).toBe("agrees");
    expect(byId.get(8)!.quranCom).toBe("as-hafs");
    const m = r.marks.find((x) => x.id === "qf-otherwise")!;
    expect(m.label).toBe("Quran.com's data gives him another reading here");
    expect(m.detail).toMatch(/: as Ḥafṣ$/);
    // a pronunciation-only reading is never set against it
    const pron = (await get<ReadingList>("/readings?kind=imala&limit=200")).body.items;
    expect(pron.flatMap((x) => x.readers.flatMap((g) => g.transmitters)).every((t) => t.quranCom === null)).toBe(true);
    const s = (await get<ReadingSummary>("/readings/summary")).body;
    expect(s.quranComCheck).toMatch(/^Quran\.com's data .* adds no reading here/);
    expect(s.sources).toMatch(/quran\.com/);
    expect(s.transmitters).toHaveLength(14);
  });

  it("a lookup's effect says it was matched by spelling, not checked in context; more than one listed reading is shown", async () => {
    const w = (await get<AyahReadings>("/verses/1:4/readings?pos=1")).body.words[0]!;
    expect(w.variants[0]!.marks.find((m) => m.id === "by-spelling")!.label).toBe("Matched by spelling elsewhere in the Book, not checked in context");
    const w2 = (await get<AyahReadings>("/verses/1:7/readings?pos=4")).body.words[0]!;
    const q = w2.variants.flatMap((v) => v.readers.flatMap((g) => g.transmitters)).find((t) => t.name === "Qālūn" && t.listed)!;
    expect(q.listed!.map((l) => l.hafs)).toEqual([true, false]);
  });

  it("the summary counts each unconfirmed class", async () => {
    const s = (await get<ReadingSummary>("/readings/summary")).body;
    const r = Object.fromEntries(s.unconfirmed.readings.map((u) => [u.id, u.all]));
    for (const k of ["converted", "no-arabic", "taysir-only", "kfgqpc-only", "otherwise", "not-compared", "qf-otherwise", "by-spelling", "by-rule", "not-found", "alternatives"]) expect(r[k]).toBeGreaterThan(0);
    const a = Object.fromEntries(s.unconfirmed.ayahAs.map((u) => [u.id, u.count]));
    expect(a["no-words"]).toBe(4);
    expect(a.unlit).toBe(4);
    expect(a.converted).toBeGreaterThan(0);
  });
});

describe("the summary", () => {
  it("counts by kind, effect, transmitter and every sūrah, with the draft status and the credit", async () => {
    const s = (await get<ReadingSummary>("/readings/summary")).body;
    expect(s.status).toBe("draft");
    expect(s.sources).toMatch(/CC BY-SA 4\.0/);
    expect(s.transmitters).toHaveLength(14);
    expect(s.chapters).toHaveLength(114);
    expect(s.kinds.reduce((a, k) => a + k.count, 0)).toBe(s.total);
    expect(s.effects.reduce((a, e) => a + e.all, 0)).toBe(s.total);
    expect(s.effects.reduce((a, e) => a + e.count, 0)).toBe(s.total - s.pronunciation);
    expect(s.chapters.reduce((a, c) => a + c.all, 0)).toBe(s.total);
    // Ḥafṣ's own alternatives: 30:54 (three words) and 52:37
    expect(s.transmitters.find((t) => t.transmitter === "Ḥafṣ")!.all).toBe(4);
  });
});
