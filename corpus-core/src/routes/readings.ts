// Variant readings (qirāʾāt) routes: an āyah's readings by word, the Book-wide list with filters,
// and the counts. They list and count; none says what a reading means. Mounted by both hosts
// (see routes/content.ts); the research server gates them by the `readings` plan feature.

import { Hono, type Context } from "hono";
import type { CorpusServices } from "../corpus-services.js";
import { ReadingQueryError } from "../readings.js";

const int = (v: string | undefined) => (v !== undefined && /^\d+$/.test(v) ? Number(v) : undefined);
/** ?kind=a&kind=b and ?kind=a,b both name several */
const many = (c: Context, name: string) =>
  (c.req.queries(name) ?? []).flatMap((v) => v.split(",")).map((v) => v.trim()).filter(Boolean);

export function readingRoutes(svc: CorpusServices): Hono {
  const r = new Hono();

  // counts by kind, effect, transmitter and sūrah; the draft status and the sources
  r.get("/readings/summary", async (c) => c.json(await svc.readings.summary()));

  // ?kind= &effect= (one or several) &transmitter= (ids) &root= (Arabic or Buckwalter) &chapter=
  // &q= (an āyah key) &pronunciation=1 (also the pronunciation-only kinds) &limit= &offset=
  r.get("/readings", async (c) => {
    const ts = many(c, "transmitter");
    if (ts.some((t) => !/^\d+$/.test(t))) return c.json({ detail: "transmitter must be an id (1 to 14)" }, 422);
    const ch = c.req.query("chapter");
    if (ch !== undefined && ch !== "" && int(ch) === undefined) return c.json({ detail: "chapter must be 1 to 114" }, 422);
    try {
      return c.json(await svc.readings.list({
        kinds: many(c, "kind"),
        effects: many(c, "effect"),
        transmitters: ts.map(Number),
        root: c.req.query("root") || undefined,
        chapter: ch ? int(ch) : undefined,
        q: c.req.query("q") || undefined,
        pronunciation: c.req.query("pronunciation") === "1",
        limit: int(c.req.query("limit")),
        offset: int(c.req.query("offset")),
      }));
    } catch (e) {
      if (e instanceof ReadingQueryError) return c.json({ detail: e.message }, 422);
      throw e;
    }
  });

  // the āyah as one transmitter reads it (id 1–14): printed, reconstructed, or for Ḥafṣ our text
  r.get("/verses/:key/readings/as/:transmitter", async (c) => {
    const key = c.req.param("key"), tq = c.req.param("transmitter");
    if (!/^\d+$/.test(tq)) return c.json({ detail: "transmitter must be an id (1 to 14)" }, 422);
    const out = await svc.readings.verseAs(key, Number(tq));
    if (!out) return c.json({ detail: `verse or transmitter not found: ${key}, ${tq}` }, 404);
    return c.json(out);
  });

  // ?pos= one word only
  r.get("/verses/:key/readings", async (c) => {
    const key = c.req.param("key");
    const pq = c.req.query("pos");
    const pos = pq === undefined || pq === "" ? undefined : int(pq);
    if (pq && (pos === undefined || pos < 1)) return c.json({ detail: "pos must be a word number from 1" }, 422);
    const out = await svc.readings.verse(key, pos);
    if (!out) return c.json({ detail: `verse not found: ${key}` }, 404);
    return c.json(out);
  });

  return r;
}
