// The research server's HTTP surface: accounts, roles and plans, the corpus (/corpus), each
// account's research (/research), the community (submissions, claims, review), admin, and the
// hosted MCP (/mcp). The route table, with who may call what, is in SERVER.md ("Routes").

import { Hono } from "hono";
import { cors } from "hono/cors";
import { config } from "./config.js";
import { pgRunner } from "./db.js";
import { sessionMiddleware, type SessionDeps } from "./session.js";
import { requireRole, requireSession, isStaff, type Env } from "./roles.js";
import {
  requireFeature, validAudience, makeAudienceCheck, listRoles, setRoleLevel, removeRoleLevel,
  listFeatures, setFeatureMinRole, roleRank, featureMinRole,
} from "./role-ladder.js";
import { loadTiers, rankOf, setTier, removeTier, TierError, FREE } from "./plans.js";
import {
  requirePlanFeature, requireCorpusFeature, requireResearchFeature, featureMin, featuresFor, canRead,
  listRules, setRule, removeRule, isResourceKind,
} from "./resource-access.js";
import { createToken, listTokens, revokeToken } from "./api-tokens.js";
import { listUsers, setRole, listResources, isUserId, AdminError } from "./admin.js";
import { FEATURES, FEATURE_GROUPS } from "./plan-features.js";
import { corpusApp } from "./corpus/serve.js";
import { pgCorpus } from "./corpus/pg-corpus.js";
import { createCorpusServices, type CorpusServices } from "../../corpus-core/src/corpus-services.js";
import { corpusRunner, researchConnections } from "./db.js";
import { researchApp } from "./research/serve.js";

/** The corpus services over Postgres — one set per process, so their in-memory indexes are built
 *  once. server.ts warms them at startup. */
export const cloudCorpus: CorpusServices = createCorpusServices(pgCorpus(corpusRunner));
import { loadPrincipal, setDisplayName, setPlan, userIdByEmail, AccountLookupError } from "./accounts.js";
import {
  createSubmission, listMine, getSubmission, SubmissionError, type SubmissionItemInput,
} from "./submissions.js";
import {
  proposeClaim, review, claimsFor, globalReading, dissentsFor, establishAsMaintainer,
  setAudience,
  divergencesAgainstGlobal, communityReadingsFor, ClaimError, type SubjectKind, type Decision,
} from "./claims.js";
import { mountMcp } from "./mcp-http.js";

/** `session` swaps how a bearer is checked (tests sign tokens with a local key). */
export function createApp(opts: { session?: Partial<SessionDeps> } = {}): Hono<Env> {
  const app = new Hono<Env>();

  // CORS for the app's origins (config.corsOrigins). It has to cover EVERY route the app calls,
  // or the browser blocks the request and the app can't tell that apart from the server being
  // down. No credentials: the app sends its SSO access token as a bearer, never a cookie. The 401
  // header is exposed so the app can see an invalid_token answer.
  app.use("*", cors({
    origin: config.corsOrigins,
    allowHeaders: ["Authorization", "Content-Type"],
    exposeHeaders: ["WWW-Authenticate"],
    maxAge: 600,
  }));

  app.get("/health", (c) => c.json({ status: "ok", service: "research-server" }));

  // the hosted MCP (mcp-http.ts) — it checks its own token and calls the routes below in-process
  mountMcp(app);

  // everything below may know who the caller is
  app.use("*", sessionMiddleware(opts.session));

  app.get("/me", requireRole("reader"), async (c) => {
    const me = c.get("user")!;
    const p = await loadPrincipal(pgRunner, me.id);
    const tiers = await loadTiers(pgRunner);
    const plan = me.plan ?? FREE;
    return c.json({
      id: me.id, role: me.role,
      email: p?.email ?? "", displayName: p?.displayName ?? "",
      // The billing axis. `planActive` = this account may read the community resource right now
      // (its tier, not lapsed) — the flag the app's community UI reads. Never infer from the name.
      plan,
      planLabel: tiers.get(plan)?.label ?? plan,
      planRank: rankOf(tiers, plan),
      planExpiresAt: me.planExpiresAt ?? null,
      planActive: canRead(me, await featureMin(pgRunner, "community"), tiers),
      // every plan feature → may this account use it (plan-features.ts); the app shows the locks
      features: await featuresFor(pgRunner, me),
      // the role axis: its place on the ladder, and whether publishing is open to it
      roleRank: p?.roleRank ?? null,
      roleLabel: (await listRoles(pgRunner)).find((x) => x.name === me.role)?.label || me.role,
      canPublish: (p?.roleRank ?? -1) >= (await roleRank(pgRunner, await featureMinRole(pgRunner, "publish"))),
      publishRole: await featureMinRole(pgRunner, "publish"),
    });
  });

  // Grant or revoke a plan tier. Maintainer-only — the manual stand-in for billing until it is
  // wired. `expiresInDays` omitted = a grant that never lapses; plan 'free' revokes.
  app.post("/plan", requireRole("maintainer"), async (c) => {
    const body = (await c.req.json().catch(() => ({}))) as
      { email?: string; plan?: string; expiresInDays?: number | null };
    if (!body.email || !body.plan) return c.json({ detail: "email and plan are required" }, 422);
    try {
      const userId = await userIdByEmail(pgRunner, body.email);   // unknown 404, shared 409
      await setPlan(pgRunner, { userId, plan: body.plan, expiresInDays: body.expiresInDays ?? null });
    } catch (e) {
      if (e instanceof TierError || e instanceof AccountLookupError) return c.json({ detail: e.message }, e.status as 400);
      throw e;
    }
    return c.json({ ok: true, email: body.email.trim().toLowerCase(), plan: body.plan });
  });

  // --- the plan ladder: data, edited at runtime (plans.ts) ---
  // Public read so the app can show what each tier is; edits are a maintainer act.
  app.get("/plan-tiers", async (c) => c.json([...(await loadTiers(pgRunner)).values()]));

  app.put("/plan-tiers/:name", requireRole("maintainer"), async (c) => {
    const body = (await c.req.json().catch(() => ({}))) as { rank?: number; label?: string };
    try {
      return c.json(await setTier(pgRunner, { name: c.req.param("name"), rank: Number(body.rank), label: body.label }));
    } catch (e) {
      if (e instanceof TierError) return c.json({ detail: e.message }, e.status as 400);
      throw e;
    }
  });

  app.delete("/plan-tiers/:name", requireRole("maintainer"), async (c) => {
    try {
      await removeTier(pgRunner, c.req.param("name"));
      return c.json({ ok: true });
    } catch (e) {
      if (e instanceof TierError) return c.json({ detail: e.message }, e.status as 400);
      throw e;
    }
  });

  // --- resources are plan-based (resource-access.ts); features below are role-based ---
  // Public read, so the app can say what a resource needs BEFORE the reader hits a 401/402.
  app.get("/resource-access", async (c) => c.json(await listRules(pgRunner)));
  // every plan feature, in its group, with what it needs — the Admin screen's list
  app.get("/plan-features", async (c) => c.json({
    groups: FEATURE_GROUPS,
    features: await Promise.all(FEATURES.map(async (f) => ({ ...f, minPlan: await featureMin(pgRunner, f.key) }))),
  }));

  /** Set a resource's minimum tier: {minPlan: "<tier>" | "free" | null (= public)}. */
  app.put("/resource-access/:kind/:key", requireRole("maintainer"), async (c) => {
    const kind = c.req.param("kind"), key = c.req.param("key");
    const body = (await c.req.json().catch(() => ({}))) as { minPlan?: string | null };
    if (!isResourceKind(kind)) return c.json({ detail: `unknown resource kind: ${kind}` }, 422);
    if (body.minPlan === undefined) return c.json({ detail: "minPlan is required (a tier, or null for public)" }, 422);
    try {
      return c.json(await setRule(pgRunner, kind, key, body.minPlan, c.get("user")!.id));
    } catch (e) {
      if (e instanceof TierError) return c.json({ detail: e.message }, e.status as 400);
      throw e;
    }
  });

  /** Drop a per-item rule (a translation or lexicon then needs only what the corpus needs). */
  app.delete("/resource-access/:kind/:key", requireRole("maintainer"), async (c) => {
    const kind = c.req.param("kind");
    if (!isResourceKind(kind)) return c.json({ detail: `unknown resource kind: ${kind}` }, 422);
    try {
      await removeRule(pgRunner, kind, c.req.param("key"));
      return c.json({ ok: true });
    } catch (e) {
      if (e instanceof TierError) return c.json({ detail: e.message }, e.status as 400);
      throw e;
    }
  });

  // --- the role ladder (role-ladder.ts): data, like the plan tiers ---
  app.get("/roles", async (c) => c.json(await listRoles(pgRunner)));
  app.put("/roles/:name", requireRole("maintainer"), async (c) => {
    const body = (await c.req.json().catch(() => ({}))) as { rank?: number; label?: string };
    try {
      return c.json(await setRoleLevel(pgRunner, { name: c.req.param("name"), rank: body.rank, label: body.label }));
    } catch (e) {
      if (e instanceof TierError) return c.json({ detail: e.message }, e.status as 400);
      throw e;
    }
  });
  app.delete("/roles/:name", requireRole("maintainer"), async (c) => {
    try {
      await removeRoleLevel(pgRunner, c.req.param("name"));
      return c.json({ ok: true });
    } catch (e) {
      if (e instanceof TierError) return c.json({ detail: e.message }, e.status as 400);
      throw e;
    }
  });
  /** Which role each configurable feature needs (today: publishing). */
  app.get("/feature-access", async (c) => c.json(await listFeatures(pgRunner)));
  app.put("/feature-access/:feature", requireRole("maintainer"), async (c) => {
    const body = (await c.req.json().catch(() => ({}))) as { minRole?: string };
    try {
      await setFeatureMinRole(pgRunner, c.req.param("feature"), String(body.minRole ?? ""));
      return c.json({ ok: true });
    } catch (e) {
      if (e instanceof TierError) return c.json({ detail: e.message }, e.status as 400);
      throw e;
    }
  });

  // --- the in-app Admin screen (admin.ts) — maintainer-only ---
  const adminErr = (e: unknown) => {
    if (e instanceof AdminError || e instanceof TierError) return { detail: e.message, status: e.status };
    throw e;
  };

  app.get("/admin/users", requireRole("maintainer"), async (c) => c.json(await listUsers(pgRunner)));

  app.put("/admin/users/:id/role", requireRole("maintainer"), async (c) => {
    const { role } = (await c.req.json().catch(() => ({}))) as { role?: string };
    try {
      await setRole(pgRunner, c.req.param("id"), String(role ?? ""));
      return c.json({ ok: true });
    } catch (e) { const x = adminErr(e); return c.json({ detail: x.detail }, x.status as 400); }
  });

  /** The same grant as POST /plan, by user id (the Admin screen lists users, not emails). */
  app.put("/admin/users/:id/plan", requireRole("maintainer"), async (c) => {
    const body = (await c.req.json().catch(() => ({}))) as { plan?: string; expiresInDays?: number | null };
    if (!body.plan) return c.json({ detail: "plan is required" }, 422);
    const id = c.req.param("id");
    if (!isUserId(id) || !(await pgRunner.query("SELECT 1 FROM users WHERE id = $1", [id])).length) {
      return c.json({ detail: "no such user" }, 404);
    }
    try {
      await setPlan(pgRunner, { userId: id, plan: body.plan, expiresInDays: body.expiresInDays ?? null });
      return c.json({ ok: true });
    } catch (e) { const x = adminErr(e); return c.json({ detail: x.detail }, x.status as 400); }
  });

  /** Every translation and dictionary with its rule — unfiltered, unlike the public lists. */
  app.get("/admin/resources", requireRole("maintainer"), async (c) =>
    c.json(await listResources(corpusRunner, pgRunner)));

  // The Qur'an corpus itself, from Postgres — a RESOURCE, so its gate is the corpus plan rule.
  app.use("/corpus/*", requireCorpusFeature(pgRunner));
  app.route("/corpus", corpusApp(cloudCorpus, pgRunner));

  // --- each account's own research (research/serve.ts): private, by row-level security ---
  // a locked interaction / research feature is read-only: its writes are refused here
  app.use("/research/*", requireResearchFeature(pgRunner));
  app.route("/", researchApp(researchConnections) as never);

  app.post("/me/name", requireRole("reader"), async (c) => {
    const { displayName } = (await c.req.json().catch(() => ({}))) as { displayName?: string };
    if (!displayName?.trim()) return c.json({ detail: "displayName is required" }, 422);
    await setDisplayName(pgRunner, c.get("user")!.id, displayName);
    return c.json({ ok: true });
  });

  // --- personal API tokens: how a headless client (the MCP) acts as you (api-tokens.ts) ---
  // A feature, so role-based: any signed-in account. You only ever see or revoke your own —
  // and only from a signed-in session, never with a token (requireSession says why).
  app.get("/me/tokens", requireRole("reader"), requireSession, async (c) =>
    c.json(await listTokens(pgRunner, c.get("user")!.id)));

  /** Mint a token. Its secret is in this response and nowhere else — show it once. */
  app.post("/me/tokens", requireRole("reader"), requireSession, requirePlanFeature("ai", pgRunner), async (c) => {
    const { label } = (await c.req.json().catch(() => ({}))) as { label?: unknown };
    const name = typeof label === "string" && label.trim() ? label.trim().slice(0, 80) : "MCP";
    return c.json(await createToken(pgRunner, c.get("user")!.id, name), 201);
  });

  app.delete("/me/tokens/:id", requireRole("reader"), requireSession, async (c) => {
    const ok = await revokeToken(pgRunner, c.get("user")!.id, c.req.param("id"));
    return ok ? c.json({ ok: true }) : c.json({ detail: "no such token of yours" }, 404);
  });

  // --- submissions: local research offered upstream (Phase 4, additive kinds only) ---
  // Publishing is a FEATURE, so it is role-based: at least the role the maintainer set for it
  // (feature_access; researcher by default). The publisher proposes who may see it (audience).
  // Only from a signed-in session: an AI assistant's token may suggest, never publish.
  const publish = requireFeature("publish", pgRunner);
  app.post("/submissions", requireRole("reader"), requireSession, publish, requirePlanFeature("publish", pgRunner), async (c) => {
    const body = (await c.req.json().catch(() => ({}))) as
      { items?: SubmissionItemInput[]; supersedes?: string | null; audience?: unknown };
    try {
      const out = await createSubmission(pgRunner, {
        authorId: c.get("user")!.id,
        items: body.items ?? [],
        supersedes: body.supersedes ?? null,
        audience: await validAudience(pgRunner, body.audience),
      });
      return c.json(out, 201);
    } catch (e) {
      if (e instanceof SubmissionError || e instanceof TierError) return c.json({ detail: e.message }, e.status as 400);
      throw e;
    }
  });

  // your own outbox — anyone who has published can see what they sent
  app.get("/submissions", requireRole("reader"), async (c) =>
    c.json(await listMine(pgRunner, c.get("user")!.id)));

  app.get("/submissions/:id", requireRole("reader"), async (c) => {
    const found = await getSubmission(pgRunner, c.req.param("id"));
    const me = c.get("user")!;
    // yours, or staff reviewing it — a submission isn't anyone else's to read before approval
    if (!found || (found.authorId !== me.id && !isStaff(me))) return c.json({ detail: "submission not found" }, 404);
    return c.json(found);
  });

  // --- claims: contending readings, review, establishment, dissent (Phase 5) ---

  /** Offer your reading of a form or root. Must carry its argument (DESIGN.md §6). A feature → role. */
  app.post("/claims", requireRole("reader"), requireSession, publish, requirePlanFeature("publish", pgRunner), async (c) => {
    const body = (await c.req.json().catch(() => ({}))) as
      { subjectKind?: SubjectKind; subjectValue?: string; payload?: never; audience?: unknown };
    try {
      return c.json(await proposeClaim(pgRunner, {
        authorId: c.get("user")!.id,
        subjectKind: body.subjectKind ?? "form",
        subjectValue: body.subjectValue ?? "",
        payload: body.payload ?? {},
        audience: await validAudience(pgRunner, body.audience),
      }), 201);
    } catch (e) {
      if (e instanceof ClaimError || e instanceof TierError) return c.json({ detail: e.message }, e.status as 400);
      throw e;
    }
  });

  // Everything below that READS the community's work is the community RESOURCE — plan-based,
  // one rule. (These were role-only before, which let a free account read paid readings.)
  const community = requirePlanFeature("community", pgRunner);

  /** Every reading of a subject, and the group's current one — what a reader compares. */
  // Each published result has an audience (a minimum role and plan); every read below shows the
  // viewer only what they may see. Staff see everything — they review it; authors see their own.
  const canSee = async (c: { get(k: "user"): Env["Variables"]["user"] }) => makeAudienceCheck(pgRunner, c.get("user"));

  app.get("/claims", community, async (c) => {
    const kind = (c.req.query("subjectKind") ?? "form") as SubjectKind;
    const value = c.req.query("subjectValue") ?? "";
    const see = await canSee(c);
    return c.json({
      claims: await claimsFor(pgRunner, kind, value, see),
      global: await globalReading(pgRunner, kind, value, see),
    });
  });

  app.get("/claims/:id/dissents", community, async (c) => {
    // a dissent belongs to its reading: hidden with it
    const see = await canSee(c);
    const versions = await pgRunner.query(
      `SELECT cv.audience_role, cv.audience_plan, c.author_id FROM claim_versions cv JOIN claims c ON c.id = cv.claim_id
        WHERE cv.claim_id = $1`, [c.req.param("id")]);
    if (!versions.length || !versions.some(see)) return c.json([]);
    return c.json(await dissentsFor(pgRunner, c.req.param("id")));
  });

  /**
   * ⚖ Where I stand apart — computed LIVE, the remote-only replacement for the old local
   * mirror. The client sends the forms it has established; we diff against the group's current
   * readings and return the differences. The community resource — the group's readings never
   * land on the client's disk, so the gate is real.
   */
  app.post("/divergences", requirePlanFeature("divergences", pgRunner), async (c) => {
    const body = (await c.req.json().catch(() => ({}))) as { forms?: unknown };
    const forms = body.forms ?? [];
    // shape-checked and capped: each form costs queries, so an unbounded list could tie up the pool
    const ok = (f: unknown): f is { subjectKind?: SubjectKind; subjectValue: string; meaning: string } =>
      !!f && typeof f === "object" && typeof (f as { subjectValue?: unknown }).subjectValue === "string" &&
      typeof (f as { meaning?: unknown }).meaning === "string" &&
      [undefined, "form", "root"].includes((f as { subjectKind?: string }).subjectKind);
    if (!Array.isArray(forms) || !forms.every(ok)) {
      return c.json({ detail: "forms must be a list of {subjectValue, meaning, subjectKind?: form|root}" }, 422);
    }
    if (forms.length > 5000) return c.json({ detail: "at most 5000 forms per request" }, 413);
    return c.json(await divergencesAgainstGlobal(pgRunner, forms, await canSee(c)));
  });

  /**
   * The community's readings of a word (its root + its exact form), for the reader's indication
   * chips — the live, gated replacement for the old local derived_peer_indications mirror. PAID.
   */
  app.get("/community/readings", community, async (c) =>
    c.json(await communityReadingsFor(pgRunner, {
      root: c.req.query("root") || null,
      lemma: c.req.query("lemma") || null,
    }, await canSee(c))));

  /**
   * Approve or object. Establishment is decided here: approvals ≥ requiredApprovals AND
   * approvals > objections — a majority of the votes cast. An objection never blocks; against
   * an established reading it becomes a dissent.
   */
  app.post("/claims/:id/versions/:version/review", requireRole("moderator"), async (c) => {
    const body = (await c.req.json().catch(() => ({}))) as
      { decision?: Decision; comment?: string; payload?: unknown; audience?: unknown };
    if (body.decision !== "approve" && body.decision !== "object") {
      return c.json({ detail: "decision must be approve or object" }, 422);
    }
    const me = c.get("user")!;
    try {
      // approving may confirm or change who can see it (the publisher only proposed it)
      if (body.decision === "approve" && body.audience !== undefined) {
        await setAudience(pgRunner, c.req.param("id"), Number(c.req.param("version")), await validAudience(pgRunner, body.audience));
      }
      return c.json(await review(pgRunner, {
        claimId: c.req.param("id"), version: Number(c.req.param("version")),
        moderatorId: me.id, moderatorRole: me.role,
        decision: body.decision, comment: body.comment, payload: body.payload,
      }));
    } catch (e) {
      if (e instanceof ClaimError || e instanceof TierError) return c.json({ detail: e.message }, e.status as 400);
      throw e;
    }
  });

  /** A maintainer establishing directly (DESIGN.md §6); it is recorded as their act. */
  app.post("/claims/:id/versions/:version/establish", requireRole("maintainer"), async (c) => {
    const body = (await c.req.json().catch(() => ({}))) as { comment?: string; audience?: unknown };
    try {
      if (body.audience !== undefined) {
        await setAudience(pgRunner, c.req.param("id"), Number(c.req.param("version")), await validAudience(pgRunner, body.audience));
      }
      await establishAsMaintainer(pgRunner, {
        claimId: c.req.param("id"), version: Number(c.req.param("version")),
        maintainerId: c.get("user")!.id, comment: body.comment,
      });
      return c.json({ ok: true });
    } catch (e) {
      if (e instanceof ClaimError) return c.json({ detail: e.message }, e.status as 400);
      throw e;
    }
  });

  return app;
}
