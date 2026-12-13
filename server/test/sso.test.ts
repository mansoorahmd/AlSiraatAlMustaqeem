// Sign-in through the MQ SSO, with no network (fixtures/sso-fixture.ts stands in for Keycloak).
// What must hold:
//   • the verifier accepts only this issuer's access tokens for this client, signed by its keys
//   • the middleware answers an invalid bearer with 401 invalid_token on ANY route, an unverified
//     email with 403, and leaves a request with no bearer anonymous
//   • the first sight of a person makes one free student; later sights find the same account
//   • a personal API token works only while its owner has signed in through the SSO recently,
//     through the routes and through the hosted MCP alike

import { describe, it, expect, beforeAll, beforeEach } from "vitest";
import { Hono } from "hono";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { SignJWT, UnsecuredJWT } from "jose";
import { runMigrations, type SqlRunner } from "../src/migrate.js";
import { createVerifier } from "../src/oidc.js";
import { sessionMiddleware } from "../src/session.js";
import { userForSso } from "../src/identity.js";
import { loadPrincipal, setPlan } from "../src/accounts.js";
import { createToken, userForToken } from "../src/api-tokens.js";
import { mountMcp } from "../src/mcp-http.js";
import { requireRole, type Env } from "../src/roles.js";
import { pgliteRunner } from "./fixtures/corpus-fixture.js";
import { ssoFixture, newKey, signAccessToken, ISSUER, CLIENT, type SsoFixture } from "./fixtures/sso-fixture.js";

const MIGR = join(dirname(fileURLToPath(import.meta.url)), "..", "migrations");
let sso: SsoFixture;
let r: SqlRunner;

beforeAll(async () => {
  sso = await ssoFixture();
  r = pgliteRunner().r;
  await runMigrations(r, MIGR);
});
beforeEach(async () => { await r.exec("DELETE FROM users;"); });

describe("the token verifier", () => {
  it("accepts a good access token and reads its claims", async () => {
    const claims = await sso.verifier(await sso.token("u-1", { email: "Amina@Example.org", name: "Amina" }));
    expect(claims).toEqual({
      sub: "u-1", email: "amina@example.org", emailVerified: true, name: "Amina", preferredUsername: "u-1",
    });
  });

  it("finds the keys through discovery once, then reuses them", async () => {
    const fresh = await ssoFixture();
    await fresh.verifier(await fresh.token("a"));
    await fresh.verifier(await fresh.token("b"));
    expect(fresh.fetch.calls).toEqual([
      `${ISSUER}/.well-known/openid-configuration`, `${ISSUER}/protocol/openid-connect/certs`,
    ]);
  });

  it("refuses an expired token", async () => {
    expect(await sso.verifier(await sso.token("u-1", {}, { expiresIn: -120 }))).toBeNull();
  });

  it("refuses another issuer's token, without asking anyone", async () => {
    const fresh = await ssoFixture();
    expect(await fresh.verifier(await fresh.token("u-1", {}, { iss: "https://evil.test/realms/mq" }))).toBeNull();
    expect(await fresh.verifier(await fresh.token("u-1", {}, { iss: `${ISSUER}/` }))).toBeNull();
    expect(fresh.fetch.calls).toEqual([]);
  });

  it("refuses a token issued to another client (azp)", async () => {
    expect(await sso.verifier(await sso.token("u-1", { azp: "another-app" }))).toBeNull();
    expect(await sso.verifier(await sso.token("u-1", { azp: undefined }))).toBeNull();
  });

  it("refuses an ID token (typ ID), and a token with no typ", async () => {
    expect(await sso.verifier(await sso.token("u-1", { typ: "ID" }))).toBeNull();
    expect(await sso.verifier(await sso.token("u-1", { typ: undefined }))).toBeNull();
  });

  it("refuses alg none and an HMAC-signed token", async () => {
    const now = Math.floor(Date.now() / 1000);
    const claims = { typ: "Bearer", azp: CLIENT, email: "x@example.org", email_verified: true };
    const none = new UnsecuredJWT(claims).setIssuer(ISSUER).setSubject("u-1").setIssuedAt(now).setExpirationTime(now + 300).encode();
    expect(await sso.verifier(none)).toBeNull();
    const hs = await new SignJWT(claims).setProtectedHeader({ alg: "HS256", kid: "k1" })
      .setIssuer(ISSUER).setSubject("u-1").setIssuedAt(now).setExpirationTime(now + 300)
      .sign(new TextEncoder().encode("a shared secret that is long enough for HS256!"));
    expect(await sso.verifier(hs)).toBeNull();
  });

  it("refuses a token signed by a key the issuer never published (unknown kid, or a forged k1)", async () => {
    const other = await newKey();
    expect(await sso.verifier(await sso.token("u-1", {}, { key: other.privateKey, kid: "k9" }))).toBeNull();
    expect(await sso.verifier(await sso.token("u-1", {}, { key: other.privateKey, kid: "k1" }))).toBeNull();
  });

  it("refuses garbage", async () => {
    for (const t of ["not-a-jwt", "a.b.c", ""]) expect(await sso.verifier(t)).toBeNull();
  });

  it("an unverified or missing email is reported, not hidden", async () => {
    expect((await sso.verifier(await sso.token("u-1", { email_verified: false })))!.emailVerified).toBe(false);
    expect((await sso.verifier(await sso.token("u-1", { email_verified: "true" })))!.emailVerified).toBe(false);
    expect((await sso.verifier(await sso.token("u-1", { email: undefined })))!.emailVerified).toBe(false);
  });

  it("an unreachable issuer gives no session, says so in the log, and is tried again", async () => {
    const fresh = await ssoFixture();
    fresh.fetch.down = true;
    const token = await fresh.token("u-1");
    expect(await fresh.verifier(token)).toBeNull();
    expect(fresh.logged.join("\n")).toMatch(/could not check a token against https:\/\/sso\.test/);
    expect(fresh.logged.join("\n")).not.toContain(token);
    fresh.fetch.down = false;
    expect((await fresh.verifier(token))?.sub).toBe("u-1");
  });

  it("an invalid token is not logged", async () => {
    const fresh = await ssoFixture();
    await fresh.verifier(await fresh.token("u-1", {}, { expiresIn: -120 }));
    expect(fresh.logged).toEqual([]);
  });

  it("the dev issuer is verified against its own key file, and only that", async () => {
    const dir = mkdtempSync(join(tmpdir(), "mqrg-dev-oidc-"));
    try {
      const dev = await newKey();
      const file = join(dir, "jwks.json");
      writeFileSync(file, JSON.stringify({ keys: [{ ...dev.publicJwk, kid: "dev-1" }] }));
      const DEV = "https://dev-issuer.invalid/realms/mq";
      const v = createVerifier({
        issuer: ISSUER, clientId: CLIENT, algorithms: ["RS256"], fetch: sso.fetch, dev: { issuer: DEV, jwksFile: file },
      });
      expect((await v(await signAccessToken(dev.privateKey, "dev-1", DEV, "dev:ui")))?.sub).toBe("dev:ui");
      // the production issuer still works beside it
      expect((await v(await sso.token("u-1")))?.sub).toBe("u-1");
      // a dev-issuer token signed by any other key, or a dev key claiming the real issuer: no
      const stranger = await newKey();
      expect(await v(await signAccessToken(stranger.privateKey, "dev-1", DEV, "dev:ui"))).toBeNull();
      expect(await v(await signAccessToken(dev.privateKey, "dev-1", ISSUER, "u-1"))).toBeNull();
      // and without the dev option the dev issuer is a stranger
      expect(await sso.verifier(await signAccessToken(dev.privateKey, "dev-1", DEV, "dev:ui"))).toBeNull();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

/** A small app behind the real middleware: one public route, one that needs a sign-in. */
function appWithSession() {
  const app = new Hono<Env>();
  app.use("*", sessionMiddleware({ verify: sso.verifier, runner: r }));
  app.get("/public", (c) => c.json({ user: c.get("user") ?? null }));
  app.get("/me", requireRole("reader"), (c) => c.json(c.get("user")));
  return app;
}
const bearer = (t: string) => ({ headers: { authorization: `Bearer ${t}` } });

describe("the session middleware", () => {
  it("no bearer: anonymous — the public route answers, the guarded one says 401", async () => {
    const app = appWithSession();
    expect(await (await app.request("/public")).json()).toEqual({ user: null });
    expect((await app.request("/me")).status).toBe(401);
  });

  it("an invalid bearer is 401 invalid_token on any route, the public one included", async () => {
    const app = appWithSession();
    for (const t of ["not-a-jwt", await sso.token("u-1", {}, { expiresIn: -120 }), await sso.token("u-1", { typ: "ID" })]) {
      for (const path of ["/public", "/me"]) {
        const res = await app.request(path, bearer(t));
        expect(res.status, path).toBe(401);
        expect(res.headers.get("www-authenticate")).toBe('Bearer error="invalid_token"');
        expect(await res.json()).toMatchObject({ code: "invalid_token" });
      }
    }
    // a malformed or revoked API token too
    const res = await app.request("/public", bearer(`mqrg_${"x".repeat(43)}`));
    expect(res.status).toBe(401);
    expect(res.headers.get("www-authenticate")).toBe('Bearer error="invalid_token"');
  });

  it("a valid token with an unverified email is 403 email_unverified, and makes no account", async () => {
    const res = await appWithSession().request("/me", bearer(await sso.token("u-1", { email_verified: false })));
    expect(res.status).toBe(403);
    expect(await res.json()).toMatchObject({ code: "email_unverified" });
    expect(await r.query("SELECT 1 FROM users")).toHaveLength(0);
  });

  it("a valid token signs the person in as themselves, a person (via session)", async () => {
    const res = await appWithSession().request("/me", bearer(await sso.token("u-1")));
    expect(res.status).toBe(200);
    const me = (await res.json()) as { id: string; role: string; plan: string; via: string };
    expect(me).toMatchObject({ role: "student", plan: "free", via: "session" });
    const [row] = await r.query("SELECT id FROM users WHERE sso_sub = 'u-1'");
    expect(String(row!.id)).toBe(me.id);
  });
});

describe("identity: an account per SSO subject", () => {
  const person = (sub: string, email = `${sub}@example.org`, name: string | null = null, preferredUsername: string | null = null) =>
    ({ sub, email, name, preferredUsername });

  it("first sight makes one student on the free plan, named from the token", async () => {
    const id = await userForSso(r, person("s-1", "Amina@Example.org", "Amina Khan", "amina"));
    const p = await loadPrincipal(r, id);
    expect(p).toMatchObject({ role: "student", plan: "free", email: "amina@example.org", displayName: "Amina Khan" });
  });

  it("the name falls back to preferred_username, then nothing", async () => {
    expect((await loadPrincipal(r, await userForSso(r, person("s-2", "b@x.org", null, "bilal"))))!.displayName).toBe("bilal");
    expect((await loadPrincipal(r, await userForSso(r, person("s-3", "c@x.org"))))!.displayName).toBe("");
  });

  it("a second sight is the same account, and keeps the name the person chose", async () => {
    const id = await userForSso(r, person("s-1", "a@x.org", "Amina"));
    await r.query("UPDATE users SET display_name = 'Amina K.' WHERE id = $1", [id]);
    expect(await userForSso(r, person("s-1", "a@x.org", "Someone Else"))).toBe(id);
    expect((await loadPrincipal(r, id))!.displayName).toBe("Amina K.");
    expect(await r.query("SELECT 1 FROM users")).toHaveLength(1);
  });

  it("an email changed at the SSO is refreshed; the same email on two subjects is two accounts", async () => {
    const id = await userForSso(r, person("s-1", "old@x.org"));
    expect(await userForSso(r, person("s-1", "New@X.org"))).toBe(id);
    expect((await loadPrincipal(r, id))!.email).toBe("new@x.org");
    const other = await userForSso(r, person("s-2", "new@x.org"));
    expect(other).not.toBe(id);
  });

  it("notes the sign-in, at most once an hour", async () => {
    const id = await userForSso(r, person("s-1"));
    await r.query("UPDATE users SET sso_seen_at = now() - interval '2 hours' WHERE id = $1", [id]);
    await userForSso(r, person("s-1"));
    const [a] = await r.query("SELECT sso_seen_at > now() - interval '1 minute' AS fresh FROM users WHERE id = $1", [id]);
    expect(a!.fresh).toBe(true);
    await r.query("UPDATE users SET sso_seen_at = now() - interval '10 minutes' WHERE id = $1", [id]);
    await userForSso(r, person("s-1"));
    const [b] = await r.query("SELECT sso_seen_at < now() - interval '9 minutes' AS untouched FROM users WHERE id = $1", [id]);
    expect(b!.untouched).toBe(true);
  });

  it("parallel first sights make one row", async () => {
    const ids = await Promise.all(Array.from({ length: 6 }, () => userForSso(r, person("s-race"))));
    expect(new Set(ids).size).toBe(1);
    expect(await r.query("SELECT 1 FROM users WHERE sso_sub = 's-race'")).toHaveLength(1);
  });
});

describe("an API token can't outlive its owner's SSO sign-in", () => {
  const goStale = (id: string) =>
    r.query("UPDATE users SET sso_seen_at = now() - interval '8 days' WHERE id = $1", [id]);

  it("fresh passes; stale is refused; signing in to the app revives it (the routes)", async () => {
    const app = appWithSession();
    const signIn = async () => (await (await app.request("/me", bearer(await sso.token("t-1")))).json()) as { id: string };
    const { id } = await signIn();
    const { token } = await createToken(r, id, "MCP");

    const fresh = await app.request("/me", bearer(token));
    expect(fresh.status).toBe(200);
    expect(await fresh.json()).toMatchObject({ id, via: "token" });

    await goStale(id);
    expect((await userForToken(r, token)).status).toBe("stale");
    const stale = await app.request("/public", bearer(token));
    expect(stale.status).toBe(401);
    const body = (await stale.json()) as { code: string; detail: string };
    expect(body.code).toBe("sso_stale");
    expect(body.detail).toMatch(/sign in to the app again/i);

    await signIn();
    expect((await app.request("/me", bearer(token))).status).toBe(200);
  });

  it("the recheck period is the configured number of days", async () => {
    const id = await userForSso(r, { sub: "t-2", email: "t2@x.org", name: null, preferredUsername: null });
    const { token } = await createToken(r, id, "MCP");
    await r.query("UPDATE users SET sso_seen_at = now() - interval '3 days' WHERE id = $1", [id]);
    expect((await userForToken(r, token, 7)).status).toBe("ok");
    expect((await userForToken(r, token, 2)).status).toBe("stale");
  });

  it("the hosted MCP says the same: fresh is served, stale is a JSON-RPC 401 to sign in again", async () => {
    const id = await userForSso(r, { sub: "t-3", email: "t3@x.org", name: null, preferredUsername: null });
    await setPlan(r, { userId: id, plan: "pro" });   // the AI assistant is a pro feature by default
    const { token } = await createToken(r, id, "MCP");
    const app = new Hono<Env>();
    mountMcp(app, r);
    const initialize = (path: string, auth?: string) => app.request(path, {
      method: "POST",
      headers: {
        "content-type": "application/json", accept: "application/json, text/event-stream",
        ...(auth ? { authorization: auth } : {}),
      },
      body: JSON.stringify({
        jsonrpc: "2.0", id: 1, method: "initialize",
        params: { protocolVersion: "2025-03-26", capabilities: {}, clientInfo: { name: "test", version: "1" } },
      }),
    });

    expect((await initialize("/mcp", `Bearer ${token}`)).status).toBe(200);
    expect((await initialize(`/mcp/${token}`)).status).toBe(200);

    await goStale(id);
    for (const res of [await initialize("/mcp", `Bearer ${token}`), await initialize(`/mcp/${token}`)]) {
      expect(res.status).toBe(401);
      const body = (await res.json()) as { jsonrpc: string; error: { message: string } };
      expect(body.jsonrpc).toBe("2.0");
      expect(body.error.message).toMatch(/sign in to the app again/i);
    }
  });
});
