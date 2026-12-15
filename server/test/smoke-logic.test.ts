// The smoke CLI runs against a real server, so its *logic* is proven here instead: the same
// checks it performs (uuid default, the role ladder, the SSO subject, the account a sign-in
// makes, cleanup) against PGlite. If these pass but `npm run smoke` fails on your Postgres, the
// difference is the server/driver — which is exactly what the smoke test exists to catch.

import { describe, it, expect, beforeAll } from "vitest";
import { PGlite } from "@electric-sql/pglite";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { runMigrations, type SqlRunner } from "../src/migrate.js";
import { loadPrincipal } from "../src/accounts.js";
import { userForSso } from "../src/identity.js";

const MIGR = join(dirname(fileURLToPath(import.meta.url)), "..", "migrations");
const TAG = "smoke-logic";

let db: PGlite;
let r: SqlRunner;

beforeAll(async () => {
  db = new PGlite();
  r = {
    exec: (sql) => db.exec(sql).then(() => undefined),
    query: async (sql, params = []) => (await db.query(sql, params as unknown[])).rows as Record<string, unknown>[],
  };
  await runMigrations(r, MIGR);
});

describe("smoke checks (same assertions the CLI makes)", () => {
  it("the first and the SSO migrations are recorded", async () => {
    const names = (await r.query("SELECT name FROM _migrations ORDER BY name")).map((x) => x.name);
    expect(names).toContain("0001_init.sql");
    expect(names).toContain("0020_sso.sql");
  });

  it("users.id default mints a uuid and role defaults to student", async () => {
    const [u] = await r.query("INSERT INTO users (sso_sub, email) VALUES ($1, $1) RETURNING id, role", [`probe-${TAG}@x.invalid`]);
    const { id, role } = u as { id: string; role: string };
    expect(id).toMatch(/^[0-9a-f-]{36}$/);
    expect(role).toBe("student");
  });

  it("the role must be on the ladder, and an account needs its SSO subject", async () => {
    await expect(r.query("INSERT INTO users (sso_sub, email, role) VALUES ($1, $1, 'wizard')", [`bad-${TAG}@x.invalid`])).rejects.toThrow();
    await expect(r.query("INSERT INTO users (email) VALUES ($1)", [`nosub-${TAG}@x.invalid`])).rejects.toThrow();
  });

  it("an SSO subject makes one free student, found again by its subject", async () => {
    const sub = `sub-${TAG}`;
    const first = await userForSso(r, { sub, email: `${TAG}@x.invalid`, name: "Smoke", preferredUsername: null });
    const again = await userForSso(r, { sub, email: `moved-${TAG}@x.invalid`, name: null, preferredUsername: null });
    expect(again).toBe(first);
    expect(await loadPrincipal(r, first)).toMatchObject({ role: "student", plan: "free", email: `moved-${TAG}@x.invalid` });
  });

  it("cleanup removes only the tagged rows", async () => {
    await r.query("INSERT INTO users (sso_sub, email) VALUES ('someone-else', 'else@x.invalid')");
    const gone = await r.query("DELETE FROM users WHERE email LIKE $1 RETURNING id", [`%${TAG}%`]);
    expect(gone.length).toBe(2);
    expect(((await r.query("SELECT COUNT(*)::int AS n FROM users"))[0] as { n: number }).n).toBe(1);
  });
});
