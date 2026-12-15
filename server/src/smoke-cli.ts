// Functional smoke test against a REAL Postgres, through the real node-postgres driver.
// The unit tests run on PGlite (WASM Postgres) via a shim, so this closes the gap: server
// version, gen_random_uuid(), FK enforcement, and the account rules the SSO sign-in relies on
// (identity.ts). Writes only temporary, tagged accounts and cleans up after itself.
//
//   npm run smoke -w @alsiraat/server

import { pool, pgRunner as r } from "./db.js";
import { loadPrincipal } from "./accounts.js";
import { userForSso } from "./identity.js";

let pass = 0;
const fails: string[] = [];
const ok = (name: string, extra = "") => { pass++; console.log(`  ✔ ${name}${extra ? ` — ${extra}` : ""}`); };
const bad = (name: string, e: unknown) => {
  fails.push(name);
  console.log(`  ✖ ${name} — ${(e as Error).message}`);
};
async function check(name: string, fn: () => Promise<string | void>): Promise<void> {
  try { ok(name, (await fn()) || ""); } catch (e) { bad(name, e); }
}
/** Expect fn to be REJECTED (the constraint is doing its job). */
async function rejects(name: string, fn: () => Promise<unknown>): Promise<void> {
  try { await fn(); bad(name, new Error("expected this to be rejected, but it succeeded")); }
  catch { ok(name); }
}

const TAG = `smoke-${Date.now()}`;
const EMAIL = `${TAG}@smoke.invalid`;

console.log("\nMQRG remote — smoke test against the configured Postgres\n");

try {
  await check("connects, and the server version supports what we use", async () => {
    const [v] = await r.query("SELECT version() AS v, current_database() AS db");
    const version = String((v as { v: string }).v).split(" ").slice(0, 2).join(" ");
    const major = Number(version.replace(/[^0-9.]/g, "").split(".")[0] ?? 0);
    if (major && major < 13) {
      throw new Error(`${version}: gen_random_uuid() needs Postgres 13+, or CREATE EXTENSION pgcrypto`);
    }
    return `${version}, db=${(v as { db: string }).db}`;
  });

  await check("all migrations are applied", async () => {
    const rows = await r.query("SELECT name FROM _migrations ORDER BY name");
    const names = rows.map((x) => x.name as string);
    for (const need of ["0001_init.sql", "0020_sso.sql"]) {
      if (!names.includes(need)) throw new Error(`${need} is missing — run: npm run server:migrate`);
    }
    return names.join(", ");
  });

  // gen_random_uuid() is a DEFAULT — only exercised by an actual INSERT
  await check("gen_random_uuid() mints the users id", async () => {
    const [u] = await r.query("INSERT INTO users (sso_sub, email) VALUES ($1, $1) RETURNING id, role",
      [`probe-${EMAIL}`]);
    const { id, role } = u as { id: string; role: string };
    if (!/^[0-9a-f-]{36}$/.test(id)) throw new Error(`not a uuid: ${id}`);
    if (role !== "student") throw new Error(`role default should be student, got ${role}`);
    return `${id} (role defaults to ${role})`;
  });

  await rejects("the role must be a rung on the ladder", () =>
    r.query("INSERT INTO users (sso_sub, email, role) VALUES ($1, $1, 'wizard')", [`bad-${EMAIL}`]));

  await rejects("an account needs its SSO subject", () =>
    r.query("INSERT INTO users (email) VALUES ($1)", [`nosub-${EMAIL}`]));

  await rejects("FK rejects a dissent on a non-existent claim version", () =>
    r.query(
      `INSERT INTO dissents (id, claim_id, claim_version, author_id, payload_json)
       VALUES ($1,'clm_nope',1,gen_random_uuid(),'{}'::jsonb)`, [`dsn-${TAG}`],
    ));

  // the sign-in's account rules, through node-postgres: first sight makes one free student, a
  // second sight finds the same account, and an email change follows the SSO
  await check("an SSO subject makes one account, found again by its subject", async () => {
    const sub = `sub-${TAG}`;
    const first = await userForSso(r, { sub, email: EMAIL, name: "Smoke", preferredUsername: null });
    const again = await userForSso(r, { sub, email: `moved-${EMAIL}`, name: null, preferredUsername: null });
    if (again !== first) throw new Error("a second sign-in made a second account");
    const p = (await loadPrincipal(r, first))!;
    if (p.role !== "student" || p.plan !== "free") throw new Error(`expected a free student, got ${p.role} on ${p.plan}`);
    if (p.email !== `moved-${EMAIL}`) throw new Error(`the email wasn't refreshed (${p.email})`);
    return `${sub} → ${first}`;
  });

  await check("cleans up after itself", async () => {
    const gone = await r.query("DELETE FROM users WHERE email LIKE $1 RETURNING id", [`%${TAG}%`]);
    return `${gone.length} temporary rows removed`;
  });
} finally {
  await pool.end();
}

console.log(`\n${fails.length ? "✖" : "✔"} ${pass} passed, ${fails.length} failed`);
if (fails.length) { console.log(`  failed: ${fails.join(", ")}`); process.exitCode = 1; }
