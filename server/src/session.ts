// Bridges authentication to our Principal: the bearer says *who*, our users row says *what they
// may do*. Populates c.var.user, which requireRole / requireResource then gate on. This is the
// one place a request's identity is resolved.
//
// Two kinds of bearer (`Authorization: Bearer …`):
//   • the app — the MQ SSO's access token (oidc.ts), verified on every request. The first valid
//     token of a person makes their account (identity.ts). via = "session": a person.
//   • a headless client (the MCP) — a personal API token, `mqrg_…` (api-tokens.ts), carrying
//     exactly its owner's role and plan. via = "token".
//
// Answers, on any route (the public ones too):
//   • no bearer                         → anonymous; the guards answer 401 where sign-in is needed
//   • a bearer that isn't valid         → 401, `WWW-Authenticate: Bearer error="invalid_token"`,
//                                         code invalid_token (the app renews its token once, then
//                                         signs out)
//   • a valid SSO token whose email isn't verified → 403, code email_unverified
//   • an API token whose owner hasn't signed in for SSO_RECHECK_DAYS → 401, code sso_stale

import type { Context } from "hono";
import { createMiddleware } from "hono/factory";
import { pgRunner } from "./db.js";
import { loadPrincipal } from "./accounts.js";
import { userForToken, TOKEN_PREFIX, SSO_STALE_DETAIL } from "./api-tokens.js";
import { configuredVerifier, type TokenVerifier } from "./oidc.js";
import { userForSso } from "./identity.js";
import type { SqlRunner } from "./migrate.js";
import type { Env } from "./roles.js";

export interface SessionDeps {
  /** checks an SSO access token (default: the configured issuer, oidc.ts) */
  verify: TokenVerifier;
  /** where accounts and API tokens live (default: the server's pool) */
  runner: SqlRunner;
}

const invalidToken = (c: Context, detail: string) => {
  c.header("WWW-Authenticate", 'Bearer error="invalid_token"');
  return c.json({ detail, code: "invalid_token" }, 401);
};

export function sessionMiddleware(deps: Partial<SessionDeps> = {}) {
  const runner = deps.runner ?? pgRunner;
  const verify = (token: string) => (deps.verify ?? configuredVerifier())(token);

  return createMiddleware<Env>(async (c, next) => {
    const bearer = c.req.header("authorization")?.match(/^Bearer\s+(\S+)$/i)?.[1];
    if (!bearer) return next();

    let userId: string;
    let via: "session" | "token";
    if (bearer.startsWith(TOKEN_PREFIX)) {
      const owner = await userForToken(runner, bearer);
      if (owner.status === "stale") return c.json({ detail: SSO_STALE_DETAIL, code: "sso_stale" }, 401);
      if (owner.status !== "ok") return invalidToken(c, "this API token is not valid — it may have been revoked");
      userId = owner.userId;
      via = "token";
    } else {
      const claims = await verify(bearer);
      if (!claims) return invalidToken(c, "the sign-in is not valid or has expired — sign in again");
      if (!claims.emailVerified) {
        return c.json({ detail: "verify your email address with the MQ sign-in first, then sign in again", code: "email_unverified" }, 403);
      }
      userId = await userForSso(runner, claims);
      via = "session";
    }

    // role AND plan are ours, read from the domain table — never taken from the token
    const principal = await loadPrincipal(runner, userId);
    if (!principal) return invalidToken(c, "this sign-in has no account");
    c.set("user", {
      id: principal.id, role: principal.role, roleRank: principal.roleRank,
      plan: principal.plan, planExpiresAt: principal.planExpiresAt, via,
    });
    await next();
  });
}
