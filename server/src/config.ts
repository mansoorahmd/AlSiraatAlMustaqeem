// Remote service configuration. The default connection string targets the local Postgres
// (user `postgres`, password `researchgate`, database `researchgate`, port 5432); override
// with DATABASE_URL in any real deployment. `assertDeployable()` refuses to start a production
// server (NODE_ENV=production) whose settings would be unsafe or broken — see DEPLOY.md.

const port = Number(process.env.REMOTE_PORT ?? 8100);
const env = process.env;

/** The production SSO (Keycloak realm). Local development signs in against it too. */
export const PRODUCTION_ISSUER = "https://auth.mqadmin.site/realms/mq";

const list = (v: string | undefined): string[] =>
  (v ?? "").split(",").map((s) => s.trim()).filter(Boolean);

const baseUrl = (env.REMOTE_BASE_URL ?? `http://localhost:${port}`).replace(/\/+$/, "");

export const config = {
  production: env.NODE_ENV === "production",
  databaseUrl: env.DATABASE_URL ?? "postgres://postgres:researchgate@localhost:5432/researchgate",
  port,
  /** The server's public address, e.g. https://research-gate.mqadmin.site. */
  baseUrl,
  /**
   * Browser origins allowed to call this server (CORS; no credentials: every call carries a
   * bearer token). CORS_ORIGINS replaces the default list, which is the local app
   * (http://127.0.0.1:8000, the address the SSO redirects to). The server's own public origin is
   * always allowed: the deployed web app is served from it (deploy/Caddyfile).
   * (Empty counts as unset: compose passes `CORS_ORIGINS=` when .env leaves it blank.)
   */
  corsOrigins: [...new Set([
    ...(list(env.CORS_ORIGINS).length ? list(env.CORS_ORIGINS) : ["http://127.0.0.1:8000"]),
    new URL(baseUrl).origin,
  ])],
  /** Who may sign in: the SSO whose access tokens this server accepts (src/oidc.ts). */
  oidc: {
    /** The issuer, exactly as it appears in a token's `iss`; its keys come from discovery. */
    issuer: (env.OIDC_ISSUER?.trim() || PRODUCTION_ISSUER).replace(/\/+$/, ""),
    /** A token must have been issued to this client (`azp`). */
    clientId: env.OIDC_CLIENT_ID?.trim() || "mq-research-gate",
    /** The signing algorithms accepted. */
    algorithms: list(env.OIDC_ALGORITHMS).length ? list(env.OIDC_ALGORITHMS) : ["RS256"],
    /**
     * Development and tests only (refused in production): tokens whose `iss` is this are verified
     * against the public keys in devJwksFile instead (server/scripts/ui-test-account.ts makes
     * both).
     */
    devIssuer: env.OIDC_DEV_ISSUER?.trim() || null,
    devJwksFile: env.OIDC_DEV_JWKS_FILE?.trim() || null,
  },
  /** A personal API token works only while its owner signed in through the SSO this recently. */
  ssoRecheckDays: positive(env.SSO_RECHECK_DAYS, 7),
};

function positive(v: string | undefined, fallback: number): number {
  const n = Number(v);
  return v?.trim() && Number.isFinite(n) && n > 0 ? n : fallback;
}

/** Why this environment can't run in production — empty when it can. */
export function deployProblems(e: Record<string, string | undefined> = process.env): string[] {
  const p: string[] = [];
  if (!e.DATABASE_URL) p.push("DATABASE_URL is not set");
  if (!e.REMOTE_BASE_URL?.startsWith("https://")) {
    p.push(`REMOTE_BASE_URL must be the public https:// address (got ${e.REMOTE_BASE_URL ?? "nothing"})`);
  }
  if (!e.OIDC_ISSUER?.startsWith("https://")) {
    p.push(`OIDC_ISSUER must be the SSO's https:// issuer (got ${e.OIDC_ISSUER || "nothing"})`);
  }
  for (const k of ["OIDC_DEV_ISSUER", "OIDC_DEV_JWKS_FILE"]) {
    if (e[k]?.trim()) p.push(`${k} is for development only — remove it`);
  }
  if (e.SSO_RECHECK_DAYS?.trim() && !(Number(e.SSO_RECHECK_DAYS) > 0)) {
    p.push(`SSO_RECHECK_DAYS must be a positive number of days (got ${e.SSO_RECHECK_DAYS})`);
  }
  return p;
}

/** Refuse to start a production server that would be unsafe or broken. */
export function assertDeployable(): void {
  if (!config.production) return;
  const problems = deployProblems();
  if (problems.length) {
    throw new Error(`refusing to start — fix the environment (see DEPLOY.md):\n  • ${problems.join("\n  • ")}`);
  }
}
