// The schema migration, validated against PGlite (real Postgres compiled to WASM, in-process).
// The service uses node-postgres against a real server; the same .sql runs here.

import { describe, it, expect, beforeAll } from "vitest";
import { PGlite } from "@electric-sql/pglite";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { copyFileSync, mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { runMigrations, type SqlRunner } from "../src/migrate.js";

const MIGR = join(dirname(fileURLToPath(import.meta.url)), "..", "migrations");

const runnerFor = (db: PGlite): SqlRunner => ({
  exec: (sql) => db.exec(sql).then(() => undefined),
  query: async (sql, params = []) => (await db.query(sql, params as unknown[])).rows as Record<string, unknown>[],
});

let db: PGlite;
let runner: SqlRunner;

beforeAll(async () => {
  db = new PGlite();
  runner = runnerFor(db);
  await runMigrations(runner, MIGR);
});

describe("schema migration", () => {
  it("creates every research-channel table, and none of the password sign-in's", async () => {
    const rows = await runner.query(
      "SELECT table_name FROM information_schema.tables WHERE table_schema='public'",
    );
    const names = rows.map((r) => r.table_name);
    for (const t of [
      "users", "claims", "claim_versions", "global_forms", "dissents",
      "submissions", "submission_items", "reviews", "redactions", "api_tokens", "_migrations",
    ]) {
      expect(names).toContain(t);
    }
    for (const gone of ["invites", "session", "account", "verification"]) expect(names).not.toContain(gone);
  });

  it("a new account is a student, with a uuid id and its SSO subject", async () => {
    await db.query("INSERT INTO users (sso_sub, email) VALUES ('sub-1', 'reader@example.org')");
    const rows = (await db.query<{ id: string; role: string; plan: string; seen: boolean }>(
      "SELECT id, role, plan, sso_seen_at > now() - interval '1 minute' AS seen FROM users WHERE sso_sub = 'sub-1'",
    )).rows;
    expect(rows[0]!.role).toBe("student");
    expect(rows[0]!.plan).toBe("free");
    expect(rows[0]!.seen).toBe(true);
    expect(rows[0]!.id).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/);
  });

  it("the SSO subject is required and unique; the email is not unique", async () => {
    await expect(db.query("INSERT INTO users (email) VALUES ('nosub@example.org')")).rejects.toThrow();
    await expect(db.query("INSERT INTO users (sso_sub, email) VALUES ('sub-1', 'other@example.org')")).rejects.toThrow();
    await db.query("INSERT INTO users (sso_sub, email) VALUES ('sub-2', 'reader@example.org')");
    const n = (await db.query<{ n: number }>("SELECT COUNT(*)::int AS n FROM users WHERE email = 'reader@example.org'")).rows[0]!.n;
    expect(n).toBe(2);
  });

  it("an account is a name and an email: no password, image or profile columns", async () => {
    const cols = (await runner.query(
      "SELECT column_name FROM information_schema.columns WHERE table_schema='public' AND table_name='users'",
    )).map((r) => r.column_name);
    for (const gone of ["email_verified", "image", "local_id", "birth_date", "region", "gender"]) expect(cols).not.toContain(gone);
    for (const kept of ["id", "sso_sub", "sso_seen_at", "email", "display_name", "role", "plan"]) expect(cols).toContain(kept);
  });

  it("the student rung is fixed", async () => {
    const [s] = await runner.query("SELECT fixed FROM role_levels WHERE name = 'student'");
    expect(s!.fixed).toBe(true);
  });

  it("enforces the role ladder", async () => {
    await expect(
      db.query("INSERT INTO users (sso_sub, email, role) VALUES ('sub-x', 'x@example.org', 'wizard')"),
    ).rejects.toThrow();
  });

  it("enforces referential integrity (a dissent needs a real claim version)", async () => {
    await expect(
      db.query(
        "INSERT INTO dissents (id, claim_id, claim_version, author_id, payload_json) " +
        "VALUES ('dsn_x','clm_nope',1,gen_random_uuid(),'{}'::jsonb)",
      ),
    ).rejects.toThrow();
  });

  it("is idempotent — re-running applies nothing", async () => {
    expect(await runMigrations(runner, MIGR)).toEqual([]);
  });
});

describe("0020_sso on a database that has accounts", () => {
  it("removes every account and what it owned, and keeps the configuration", async () => {
    // the schema as it stood before 0020
    const before = mkdtempSync(join(tmpdir(), "mqrg-migr-"));
    try {
      for (const f of readdirSync(MIGR).filter((f) => f.endsWith(".sql") && f < "0020")) {
        copyFileSync(join(MIGR, f), join(before, f));
      }
      const old = new PGlite();
      const r = runnerFor(old);
      await runMigrations(r, before);

      const [u] = await r.query(
        `INSERT INTO users (email, display_name, role, email_verified, birth_date, region)
         VALUES ('amina@example.org', 'Amina', 'researcher', true, '1990-01-01', 'PK') RETURNING id`);
      const [boss] = await r.query("INSERT INTO users (email, role) VALUES ('boss@example.org', 'maintainer') RETURNING id");
      const uid = String(u!.id), bid = String(boss!.id);
      // research (row-level security; the test's superuser writes past it)
      await r.query(`INSERT INTO research.notes (user_id, id, verse_key, text, created_at, updated_at)
                     VALUES ($1, 'n1', '2:2', 'a note', 0, 0)`, [uid]);
      await r.query(`INSERT INTO research.settings (user_id, key, value, updated_at) VALUES ($1, 'k', 'v', 0)`, [uid]);
      // the community: a claim, its version, a review, a dissent, the group's reading, a submission
      await r.query(`INSERT INTO claims (id, author_id, subject_kind, subject_value, current_version)
                     VALUES ('clm_1', $1, 'form', 'هُدًى', 1)`, [uid]);
      await r.query(`INSERT INTO claim_versions (claim_id, version, payload_json, schema_version)
                     VALUES ('clm_1', 1, '{}'::jsonb, 1)`);
      await r.query(`INSERT INTO reviews (id, moderator_id, decision, claim_id, claim_version)
                     VALUES ('rev_1', $1, 'approve', 'clm_1', 1)`, [bid]);
      await r.query(`INSERT INTO dissents (id, claim_id, claim_version, author_id, payload_json)
                     VALUES ('dsn_1', 'clm_1', 1, $1, '{}'::jsonb)`, [bid]);
      await r.query(`INSERT INTO global_forms (subject_kind, subject_value, claim_id, version)
                     VALUES ('form', 'هُدًى', 'clm_1', 1)`);
      await r.query(`INSERT INTO submissions (id, author_id, target_kind) VALUES ('sub_1', $1, 'additive')`, [uid]);
      await r.query(`INSERT INTO submission_items (id, submission_id, kind, payload_json, schema_version)
                     VALUES ('si_1', 'sub_1', 'note', '{}'::jsonb, 1)`);
      await r.query(`INSERT INTO redactions (id, target_kind, target_id, by_user_id, reason)
                     VALUES ('red_1', 'dissent', 'dsn_1', $1, 'test')`, [bid]);
      // what the sign-in owned, and configuration set by an account
      await r.query(`INSERT INTO api_tokens (id, user_id, token_hash, prefix) VALUES ('tok_1', $1, 'h', 'mqrg_x')`, [uid]);
      await r.query(`INSERT INTO invites (code, issued_by, role) VALUES ('code1', $1, 'researcher')`, [bid]);
      await r.query(`INSERT INTO session (id, user_id, token, expires_at) VALUES ('s1', $1, 't1', now() + interval '1 day')`, [uid]);
      await r.query(`INSERT INTO resource_access (kind, "key", min_plan, updated_by) VALUES ('translation', '131', 'pro', $1)`, [bid]);
      await r.query(`UPDATE resource_access SET updated_by = $1 WHERE kind = 'feature' AND "key" = 'notes'`, [bid]);
      await r.query(`INSERT INTO plan_tiers (name, rank, label) VALUES ('scholar', 200, 'Scholar')`);

      // now 0020
      expect(await runMigrations(r, MIGR)).toEqual(["0020_sso.sql"]);

      const count = async (t: string) => Number((await r.query(`SELECT COUNT(*)::int AS n FROM ${t}`))[0]!.n);
      for (const t of ["users", "research.notes", "research.settings", "claims", "claim_versions", "reviews",
        "dissents", "global_forms", "submissions", "submission_items", "redactions", "api_tokens"]) {
        expect(await count(t), t).toBe(0);
      }
      // the rules survive, unattributed
      const rules = await r.query(`SELECT kind, "key", min_plan, updated_by FROM resource_access
                                    WHERE (kind = 'translation' AND "key" = '131') OR (kind = 'feature' AND "key" = 'notes')`);
      expect(rules).toHaveLength(2);
      expect(rules.every((x) => x.updated_by === null)).toBe(true);
      expect(rules.find((x) => x.kind === "translation")!.min_plan).toBe("pro");
      expect(await count("plan_tiers")).toBe(3);
      expect(await count("role_levels")).toBe(6);
      expect(await count("feature_access")).toBe(1);
      // and the new sign-in works on it
      await r.query("INSERT INTO users (sso_sub, email) VALUES ('sub-a', 'amina@example.org')");
      expect(await count("users")).toBe(1);
      await old.close();
    } finally {
      rmSync(before, { recursive: true, force: true });
    }
  });
});
