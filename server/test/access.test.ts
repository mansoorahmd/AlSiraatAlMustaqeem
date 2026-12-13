// Roles decide what you may do; plans decide what you may use. This proves the plan half end to
// end: the tier ladder (data), plan FEATURES (plan-features.ts) guarding corpus reads with 401/402
// and making the reader's own records read-only, and per-item resources (translations, lexicons)
// filtered out below their tier — through the real /corpus routes over the migrated fixture
// corpus. Against real Postgres (PGlite).

import { describe, it, expect, beforeAll, beforeEach } from "vitest";
import { Hono } from "hono";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { runMigrations, type SqlRunner } from "../src/migrate.js";
import type { Env, Principal } from "../src/roles.js";
import { loadTiers, setTier, removeTier, clearTierCache, TierError } from "../src/plans.js";
import { setPlan } from "../src/accounts.js";
import {
  listRules, setRule, removeRule, featureMin, featuresFor, requirePlanFeature, requireCorpusFeature,
  requireResearchFeature, itemFilter, clearResourceAccessCache,
} from "../src/resource-access.js";
import { FEATURES, featureForCorpus, featureForResearch } from "../src/plan-features.js";
import { corpusApp } from "../src/corpus/serve.js";
import { pgCorpus } from "../src/corpus/pg-corpus.js";
import { createCorpusServices } from "../../corpus-core/src/corpus-services.js";
import { migrateCorpus } from "../src/corpus/load.js";
import { makeFixture, pgliteRunner } from "./fixtures/corpus-fixture.js";

const MIGR = join(dirname(fileURLToPath(import.meta.url)), "..", "migrations");
let r: SqlRunner;

beforeAll(async () => {
  r = pgliteRunner().r;
  await runMigrations(r, MIGR);
  await migrateCorpus({ sqlitePath: makeFixture("access.db"), runner: r });
  // one PGlite connection plays both pools: unqualified corpus tables resolve to `corpus`,
  // the app's own tables still to `public` (their names don't overlap)
  await r.exec("SET search_path TO corpus, public");
});

beforeEach(async () => {
  await r.exec(`DELETE FROM resource_access WHERE kind IN ('translation', 'lexicon');
                UPDATE resource_access SET min_plan = 'pro';
                DELETE FROM users;
                DELETE FROM plan_tiers WHERE name NOT IN ('free', 'pro');`);
  clearTierCache(r);
  clearResourceAccessCache(r);
});

const ladder = async () => {
  await setTier(r, { name: "student", rank: 50, label: "Student" });
  await setTier(r, { name: "scholar", rank: 200, label: "Scholar" });
};

describe("plan tiers are data", () => {
  it("free and pro are seeded, lowest first", async () => {
    expect([...(await loadTiers(r)).keys()]).toEqual(["free", "pro"]);
  });

  it("a maintainer adds tiers, and the ladder orders by rank", async () => {
    await ladder();
    expect([...(await loadTiers(r)).keys()]).toEqual(["free", "student", "pro", "scholar"]);
  });

  it("refuses a malformed ladder", async () => {
    await expect(setTier(r, { name: "free", rank: 5 })).rejects.toThrow(/free is always rank 0/);
    await expect(setTier(r, { name: "gold", rank: 0 })).rejects.toThrow(/reserved for free/);
    await expect(setTier(r, { name: "Gold!", rank: 5 })).rejects.toBeInstanceOf(TierError);
    await expect(setTier(r, { name: "gold", rank: 100 })).rejects.toThrow(/already used by pro/);
  });

  it("won't remove free, or a tier someone holds or a resource requires", async () => {
    await ladder();
    await expect(removeTier(r, "free")).rejects.toThrow();
    await expect(removeTier(r, "pro")).rejects.toThrow(/required by \d+ resource/);   // every feature (reset to pro)
    const [u] = await r.query(`INSERT INTO users (sso_sub, email, plan) VALUES ('s@x.org', 's@x.org', 'student') RETURNING id`);
    await expect(removeTier(r, "student")).rejects.toThrow(/held by 1 account/);
    await setPlan(r, { userId: String(u!.id), plan: "free" });
    await removeTier(r, "student");
    expect((await loadTiers(r)).has("student")).toBe(false);
  });

  it("an account can only hold a tier that exists — in code and in the database", async () => {
    const [u] = await r.query(`INSERT INTO users (sso_sub, email) VALUES ('a@x.org', 'a@x.org') RETURNING id`);
    await expect(setPlan(r, { userId: String(u!.id), plan: "ghost" })).rejects.toThrow(/unknown plan tier/);
    await expect(r.query(`UPDATE users SET plan = 'ghost' WHERE id = $1`, [u!.id])).rejects.toThrow();
  });
});

describe("feature rules", () => {
  it("migration 0013 seeds every feature: read-assist free, the rest pro", async () => {
    // beforeEach resets every rule to pro, so read the seed from a fresh database
    const fresh = pgliteRunner().r;
    await runMigrations(fresh, MIGR);
    const seeded = await listRules(fresh);
    expect(seeded.every((x) => x.kind === "feature")).toBe(true);
    const min = new Map(seeded.map((x) => [x.key, x.minPlan]));
    for (const f of FEATURES) expect(min.get(f.key), f.key).toBe(f.group === "read" ? "free" : "pro");
  });

  it("a feature can be public, free, or any tier — never removed", async () => {
    await setRule(r, "feature", "search", null);
    expect(await featureMin(r, "search")).toBeNull();
    await setRule(r, "feature", "search", "free");
    expect(await featureMin(r, "search")).toBe("free");
    await expect(removeRule(r, "feature", "search")).rejects.toThrow(/set it to public instead/);
  });

  it("refuses a malformed rule — in code and in the database", async () => {
    await expect(setRule(r, "feature", "teleport", "pro")).rejects.toThrow(/no such feature/);
    await expect(setRule(r, "translation", "*", "pro")).rejects.toThrow(/resource id/);
    await expect(setRule(r, "translation", "131", "ghost")).rejects.toThrow(/unknown plan tier/);
    await expect(r.query(`INSERT INTO resource_access (kind, "key") VALUES ('movies', 'x')`)).rejects.toThrow();
    await expect(r.query(`INSERT INTO resource_access (kind, "key") VALUES ('corpus', '*')`)).rejects.toThrow();
  });

  it("featuresFor tells a caller what they may use", async () => {
    await setRule(r, "feature", "text", "free");
    await setRule(r, "feature", "echoes", null);
    const anon = await featuresFor(r, undefined);
    const free = await featuresFor(r, { id: "f", role: "reader", plan: "free" });
    const pro = await featuresFor(r, { id: "p", role: "reader", plan: "pro" });
    expect([anon.text, anon.echoes, anon.notes]).toEqual([false, true, false]);
    expect([free.text, free.echoes, free.notes]).toEqual([true, true, false]);
    expect(Object.values(pro).every(Boolean)).toBe(true);
  });
});

describe("which feature a request uses", () => {
  it("maps every corpus route to its read-assist feature", () => {
    const cases: [string, string, string][] = [
      ["GET", "/chapters/1/verses", "text"], ["GET", "/verses/1:1", "text"], ["GET", "/verses/1:1/words", "text"],
      ["GET", "/verses/1:1/translations", "translations"], ["GET", "/translation-resources", "translations"],
      ["POST", "/search", "search"], ["POST", "/expression-search", "search"], ["GET", "/phrase-search", "search"],
      ["POST", "/construction-search", "search"], ["GET", "/construction-presets", "search"],
      ["GET", "/roots", "roots"], ["GET", "/roots/Hmd", "roots"], ["GET", "/roots/Hmd/forms", "roots"],
      ["GET", "/roots/Hmd/occurrences", "follow-root"], ["GET", "/words/occurrences", "follow-word"],
      ["GET", "/chapters/1/echoes", "echoes"], ["GET", "/verses/1:1/echoes", "echoes"],
      ["GET", "/verses/1:1/similar", "similar"],
      ["GET", "/verses/1:1/links", "lens"], ["GET", "/links/exclusive", "lens"],
      ["GET", "/chapters/1/variants", "spelling"], ["GET", "/verses/1:1/spelling", "spelling"],
      ["GET", "/verses/1:1/wazn", "wazn"],
      ["POST", "/occurrences", "search"], ["POST", "/wording-check", "search"], ["GET", "/diff", "similar"],
      ["GET", "/spellings", "spelling"], ["GET", "/spellings/2:124:3", "spelling"],
      ["GET", "/readings", "readings"], ["GET", "/readings/summary", "readings"], ["GET", "/verses/1:4/readings", "readings"], ["GET", "/verses/1:4/readings/as/2", "readings"],
      ["GET", "/chapters/20/speech-openers", "text"], ["GET", "/verses/1:7/pronouns", "text"],
      ["POST", "/spread", "roots"], ["GET", "/supplications", "search"], ["GET", "/chapters/2/frame", "compare"],
      ["GET", "/roots/Hmd/linkages", "linkages"], ["GET", "/roots/Hmd/with/rbb", "linkages"],
      ["GET", "/nowhere", "text"],
    ];
    for (const [m, p, f] of cases) expect(featureForCorpus(m, p), `${m} ${p}`).toBe(f);
  });

  it("maps research WRITES to their feature — reads are never locked", () => {
    expect(featureForResearch("GET", "/research/notes")).toBeNull();
    expect(featureForResearch("PUT", "/research/notes/n1")).toBe("notes");
    expect(featureForResearch("DELETE", "/research/refinements/x")).toBe("indications");
    expect(featureForResearch("PUT", "/research/root-meanings/Hmd")).toBe("my-meanings");
    expect(featureForResearch("PUT", "/research/motifs/m1/roots/Hmd")).toBe("motifs");
    expect(featureForResearch("PUT", "/research/cases/c1")).toBe("cases");
    expect(featureForResearch("PUT", "/research/compare-sets/s1")).toBe("compare");
    expect(featureForResearch("PUT", "/research/trails/t1")).toEqual(["follow-root", "follow-word"]);
    expect(featureForResearch("PUT", "/research/proposed/indication/i1/accept")).toBe("indications");
    expect(featureForResearch("POST", "/research/proposals")).toBe("publish");
    expect(featureForResearch("PUT", "/research/settings/theme")).toBeNull();
  });
});

// A mini app: the principal comes from headers; the REAL resource guard and the REAL corpus routes.
function makeApp() {
  const app = new Hono<Env>();
  app.use("*", async (c, next) => {
    const plan = c.req.header("x-test-plan");
    if (plan) {
      const user: Principal = {
        id: "u1", role: c.req.header("x-test-role") ?? "reader", plan,
        planExpiresAt: c.req.header("x-test-expires") ?? null,
      };
      c.set("user", user);
    }
    await next();
  });
  app.get("/community-thing", requirePlanFeature("community", r), (c) => c.json({ ok: true }));
  app.use("/research/*", requireResearchFeature(r));
  app.all("/research/*", (c) => c.json({ ok: true }));
  app.use("/corpus/*", requireCorpusFeature(r));
  app.route("/corpus", corpusApp(createCorpusServices(pgCorpus(r)), r));
  return app;
}
// built once the database exists — makeApp() at import time would capture an undefined runner
let app: Hono<Env>;
beforeAll(() => { app = makeApp(); });
const get = (path: string, plan?: string, expires?: string) => app.request(path, {
  headers: { ...(plan ? { "x-test-plan": plan } : {}), ...(expires ? { "x-test-expires": expires } : {}) },
});
const status = async (path: string, plan?: string, expires?: string) => (await get(path, plan, expires)).status;
const V = "/corpus/verses/1:1";

const allPublic = async () => { for (const f of FEATURES) await setRule(r, "feature", f.key, null); };
const send = (method: string, path: string, plan?: string) =>
  app.request(path, { method, headers: plan ? { "x-test-plan": plan } : {} });

describe("a feature guards the corpus reads that use it", () => {
  it("pro (the reset): anonymous 401, free 402, pro 200", async () => {
    expect(await status(V)).toBe(401);
    expect(await status(V, "free")).toBe(402);
    expect(await status(V, "pro")).toBe(200);
  });

  it("public: anyone, no sign-in", async () => {
    await setRule(r, "feature", "text", null);
    expect(await status(V)).toBe(200);
  });

  it("free: anonymous 401, any signed-in account 200", async () => {
    await setRule(r, "feature", "text", "free");
    expect(await status(V)).toBe(401);
    expect(await status(V, "free")).toBe(200);
  });

  it("scholar: pro is turned away naming the feature and tier; a lapsed scholar too", async () => {
    await ladder();
    await setRule(r, "feature", "text", "scholar");
    const res = await get(V, "pro");
    expect(res.status).toBe(402);
    expect(await res.json()).toMatchObject({ resource: "feature", feature: "text", plan: "scholar" });
    expect(await status(V, "scholar")).toBe(200);
    expect(await status(V, "scholar", new Date(Date.now() - 1000).toISOString())).toBe(402);
  });

  it("each tool is its own rule: reading free while roots stay pro", async () => {
    await setRule(r, "feature", "text", "free");
    expect(await status(V, "free")).toBe(200);
    expect(await status("/corpus/roots/Hmd", "free")).toBe(402);
    await setRule(r, "feature", "roots", "free");
    expect(await status("/corpus/roots/Hmd", "free")).toBe(200);
  });

  it("the variant readings are their own feature, seeded free", async () => {
    const [seed] = await r.query("SELECT 1 AS one FROM resource_access WHERE kind = 'feature' AND \"key\" = 'readings'");
    expect(seed).toBeTruthy();
    for (const p of ["/corpus/readings", "/corpus/readings/summary", "/corpus/verses/1:1/readings"]) {
      expect(await status(p), p).toBe(401);
      expect(await status(p, "free"), p).toBe(402);
    }
    await setRule(r, "feature", "readings", "free");
    const res = await get("/corpus/readings?pronunciation=1", "free");
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ total: 1, items: [{ verseKey: "1:1", kind: "imala" }] });
    expect(await status("/corpus/verses/1:1/readings", "free")).toBe(200);
    // the text stays its own rule
    expect(await status(V, "free")).toBe(402);
  });

  it("the community is a feature too", async () => {
    expect(await status("/community-thing")).toBe(401);
    await setRule(r, "feature", "community", null);
    expect(await status("/community-thing")).toBe(200);
  });
});

describe("staff pass every plan gate", () => {
  const as = (role: string, path: string, method = "GET", extra: Record<string, string> = {}) =>
    app.request(path, { method, headers: { "x-test-plan": "free", "x-test-role": role, ...extra } });

  it("a moderator or maintainer on free reads and writes what is locked to pro", async () => {
    for (const role of ["moderator", "maintainer"]) {
      expect((await as(role, V)).status).toBe(200);                                  // a corpus read
      expect((await as(role, "/corpus/readings")).status).toBe(200);                 // the variant readings
      expect((await as(role, "/community-thing")).status).toBe(200);                 // the claims they review
      expect((await as(role, "/research/notes/n1", "PUT")).status).toBe(200);        // their own records
    }
  });

  it("a learner rung is not staff: a scholar on free is still turned away", async () => {
    expect((await as("scholar", V)).status).toBe(402);
    expect((await as("researcher", "/community-thing")).status).toBe(402);
    expect((await as("scholar", "/research/notes/n1", "PUT")).status).toBe(402);
  });

  it("a lapsed plan doesn't lock staff out either", async () => {
    const lapsed = { "x-test-expires": new Date(Date.now() - 1000).toISOString() };
    expect((await as("moderator", V, "GET", lapsed)).status).toBe(200);
  });

  it("/me tells staff every feature is theirs, and per-item rules don't hide anything from them", async () => {
    await ladder();
    await setRule(r, "feature", "text", "scholar");
    await setRule(r, "lexicon", "lane", "scholar");
    const mod: Principal = { id: "m", role: "moderator", plan: "free" };
    expect(Object.values(await featuresFor(r, mod)).every(Boolean)).toBe(true);
    expect((await itemFilter(r, mod, "lexicon"))("lane")).toBe(true);
    const scholar: Principal = { id: "s", role: "scholar", plan: "free" };
    expect((await featuresFor(r, scholar)).text).toBe(false);
    expect((await itemFilter(r, scholar, "lexicon"))("lane")).toBe(false);
  });

  it("signing in is still required", async () => {
    expect(await status(V)).toBe(401);
  });
});

describe("a locked interaction feature is read-only", () => {
  it("reads pass, writes are refused naming the feature; unlocking allows the write", async () => {
    expect((await send("GET", "/research/notes", "free")).status).toBe(200);
    const w = await send("PUT", "/research/notes/n1", "free");
    expect(w.status).toBe(402);
    expect(await w.json()).toMatchObject({ feature: "notes", plan: "pro" });
    expect((await send("PUT", "/research/notes/n1", "pro")).status).toBe(200);
    await setRule(r, "feature", "notes", "free");
    expect((await send("PUT", "/research/notes/n1", "free")).status).toBe(200);
  });

  it("saving a trail needs EITHER follow feature", async () => {
    expect((await send("PUT", "/research/trails/t1", "free")).status).toBe(402);
    await setRule(r, "feature", "follow-word", "free");
    expect((await send("PUT", "/research/trails/t1", "free")).status).toBe(200);
  });
});

describe("meanings and translations are filtered wherever they appear", () => {
  beforeEach(allPublic);

  it("locked meanings leave a root's lexicon entries out, but the root still reads", async () => {
    const sources = async (plan?: string) =>
      ((await (await get("/corpus/roots/Hmd", plan)).json()) as { meanings: { source: string }[] })
        .meanings.map((m) => m.source);
    expect(await sources()).toEqual(["lane"]);
    await setRule(r, "feature", "meanings", "pro");
    expect(await sources("free")).toEqual([]);
    expect(await sources("pro")).toEqual(["lane"]);
  });

  it("locked translations leave the verse's translations out", async () => {
    await setRule(r, "feature", "translations", "pro");
    const verse = async (plan?: string) =>
      ((await (await get("/corpus/verses/1:1?translations=true", plan)).json()) as { translations: unknown[] })
        .translations.length;
    expect(await verse("free")).toBe(0);
    expect(await verse("pro")).toBeGreaterThan(0);
  });
});

describe("per-item resources are filtered, not refused", () => {
  const ids = async (path: string, plan?: string) =>
    ((await (await get(path, plan)).json()) as { resource_id?: number; id?: number }[])
      .map((t) => t.resource_id ?? t.id);

  beforeEach(async () => {
    await ladder();
    await allPublic();
    await setRule(r, "translation", "131", "scholar");
  });

  it("a translation below the caller's tier is left out; at the tier it's included", async () => {
    expect(await ids("/corpus/verses/1:1/translations")).toEqual([20]);
    expect(await ids("/corpus/verses/1:1/translations", "pro")).toEqual([20]);
    expect(await ids("/corpus/verses/1:1/translations", "scholar")).toEqual([20, 131]);
  });

  it("applies wherever translations appear — the verse and the resource list", async () => {
    const verse = async (plan?: string) =>
      ((await (await get("/corpus/verses/1:1?translations=true", plan)).json()) as { translations: { resource_id: number }[] })
        .translations.map((t) => t.resource_id);
    expect(await verse()).toEqual([20]);
    expect(await verse("scholar")).toEqual([20, 131]);
    expect(await ids("/corpus/translation-resources")).toEqual([20]);
    expect(await ids("/corpus/translation-resources", "scholar")).toEqual([20, 131]);
  });

  it("dropping the rule restores it", async () => {
    await removeRule(r, "translation", "131");
    expect(await ids("/corpus/verses/1:1/translations")).toEqual([20, 131]);
  });

  it("a dictionary below the caller's tier is left out of a root's meanings", async () => {
    await setRule(r, "lexicon", "lane", "student");
    const sources = async (plan?: string) =>
      ((await (await get("/corpus/roots/Hmd", plan)).json()) as { meanings: { source: string }[] })
        .meanings.map((m) => m.source);
    expect(await sources()).toEqual([]);                // anonymous: lane is locked
    expect(await sources("student")).toEqual(["lane"]);  // at the tier: included
  });

  it("a lexicon rule is the same predicate, keyed by source", async () => {
    await setRule(r, "lexicon", "lane", "student");
    const anon = await itemFilter(r, undefined, "lexicon");
    const student = await itemFilter(r, { id: "s", role: "reader", plan: "student" }, "lexicon");
    expect([anon("lane"), anon("lisan")]).toEqual([false, true]);
    expect(student("lane")).toBe(true);
  });
});

describe("the routes answer like the corpus code over quran.db", () => {
  beforeEach(allPublic);

  it("same 404s and the same 422 text", async () => {
    expect(await (await get("/corpus/chapters/abc")).json()).toEqual({ detail: "chapter not found: NaN" });
    expect(await status("/corpus/verses/9:9")).toBe(404);
    const bad = await get("/corpus/verses/1:1?script=klingon");
    expect(bad.status).toBe(422);
    expect(await bad.json()).toEqual({
      detail: "unknown script 'klingon'; choose from imlaei, imlaei_simple, indopak, tajweed, uthmani, uthmani_simple",
    });
  });
});
