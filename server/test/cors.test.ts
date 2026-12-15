// CORS must cover EVERY route the app calls. A browser turns a missing
// Access-Control-Allow-Origin into a thrown fetch — indistinguishable from the server being down —
// so a gap here surfaces in the app as the misleading "research server isn't reachable".
//
// The app sends its SSO access token as `Authorization: Bearer …` (never a cookie), so the rules
// are: the app's origins only, the Authorization header allowed, no credentials, preflights
// cached, and WWW-Authenticate readable so the app sees an invalid_token answer.

import { describe, it, expect } from "vitest";
import { createApp } from "../src/app.js";

const APP = "http://127.0.0.1:8000";         // the local app, the address the SSO redirects to
const EVIL = "http://evil.example.com";
// a bearer that isn't a JWT never reaches the issuer: no network in this test
const app = createApp({ session: { verify: async () => null } });

const preflight = (path: string, origin = APP) => app.request(path, {
  method: "OPTIONS",
  headers: { origin, "access-control-request-method": "GET", "access-control-request-headers": "authorization,content-type" },
});

describe("CORS for the app", () => {
  it("allows the app's origin on every kind of route it calls", async () => {
    for (const path of [
      "/me", "/me/name", "/me/tokens", "/plan-features", "/corpus/verses/1:1", "/research/notes",
      "/submissions", "/claims", "/community/readings", "/admin/users", "/health",
    ]) {
      const res = await preflight(path);
      expect(res.headers.get("access-control-allow-origin"), `missing CORS on ${path}`).toBe(APP);
    }
    const health = await app.request("/health", { headers: { origin: APP } });
    expect(health.headers.get("access-control-allow-origin")).toBe(APP);
  });

  it("does not allow another origin — not localhost, not another port, not a stranger", async () => {
    for (const origin of ["http://localhost:8000", "http://127.0.0.1:5174", EVIL]) {
      expect((await preflight("/me", origin)).headers.get("access-control-allow-origin")).not.toBe(origin);
    }
  });

  it("allows the Authorization header, caches the preflight, and never offers credentials", async () => {
    const res = await preflight("/me");
    expect(res.headers.get("access-control-allow-headers")?.toLowerCase()).toContain("authorization");
    expect(res.headers.get("access-control-allow-headers")?.toLowerCase()).toContain("content-type");
    expect(Number(res.headers.get("access-control-max-age"))).toBeGreaterThan(0);
    expect(res.headers.get("access-control-allow-credentials")).toBeNull();
  });

  it("an invalid token's 401 is readable by the app, header and all", async () => {
    const res = await app.request("/me", { headers: { origin: APP, authorization: "Bearer not-a-jwt" } });
    expect(res.status).toBe(401);
    expect(res.headers.get("access-control-allow-origin")).toBe(APP);
    expect(res.headers.get("www-authenticate")).toBe('Bearer error="invalid_token"');
    expect(res.headers.get("access-control-expose-headers")?.toLowerCase()).toContain("www-authenticate");
    expect(await res.json()).toMatchObject({ code: "invalid_token" });
  });
});
