// Verifies the MQ SSO's access tokens. The app signs in with the SSO (Keycloak, Authorization
// Code + PKCE) and sends the access token as `Authorization: Bearer …` on every request; this is
// how the server knows the token is real and whose it is.
//
// A token is accepted only when ALL of these hold:
//   • it is signed with one of the issuer's keys, found through OIDC discovery
//     (<issuer>/.well-known/openid-configuration → jwks_uri), never a hard-coded endpoint, by an
//     allowed algorithm (RS256 unless OIDC_ALGORITHMS says otherwise; never `none` or an HMAC)
//   • `iss` is exactly the configured issuer, and it is not expired (30 s clock tolerance)
//   • `azp` is this client (mq-research-gate): it was issued to this app, not another
//   • `typ` is "Bearer": an access token, not an ID token
// `aud` is not checked: Keycloak's access tokens name the account service there, not this app.
//
// Discovery and the key set are fetched lazily, on the first token, then cached (jose refetches
// the keys when a token names a key it hasn't seen, so the SSO can rotate them). A failed
// discovery is retried on the next token. verify() never throws: anything wrong gives null, and
// a failure to REACH the issuer is logged as such (an invalid token is not logged, and a token is
// never logged at all).
//
// Development and tests only: a second issuer (OIDC_DEV_ISSUER) whose public keys are read from
// a local JWKS file (OIDC_DEV_JWKS_FILE). The token's unverified `iss` picks which issuer to
// verify against; the verification is then complete either way. Refused in production
// (config.ts deployProblems).

import { readFile } from "node:fs/promises";
import {
  createLocalJWKSet, createRemoteJWKSet, customFetch, decodeJwt, errors, jwtVerify,
  type JSONWebKeySet, type JWTPayload, type JWTVerifyGetKey,
} from "jose";
import { config } from "./config.js";

/** What the server takes from a verified access token. */
export interface SsoClaims {
  /** the SSO's subject: who this is */
  sub: string;
  /** lowercased; "" when the token has none */
  email: string;
  /** the `email_verified` claim is exactly true (and there is an email) */
  emailVerified: boolean;
  name: string | null;
  preferredUsername: string | null;
}

/** Resolves a bearer token to its claims, or null when it isn't a valid access token. */
export type TokenVerifier = (token: string) => Promise<SsoClaims | null>;

export type FetchLike = (url: string, init: RequestInit) => Promise<Response>;

export interface VerifierOptions {
  issuer: string;
  clientId: string;
  algorithms: string[];
  /** seconds of clock skew tolerated on exp / iat / nbf (default 30) */
  clockToleranceSec?: number;
  /** how discovery and the key set are fetched (default: global fetch) */
  fetch?: FetchLike;
  /** milliseconds before a discovery or key-set request gives up (default 5000) */
  timeoutMs?: number;
  /** development only: a second issuer, verified against a local JWKS file */
  dev?: { issuer: string; jwksFile: string } | null;
  /** where unreachable-issuer problems are reported (default console.error) */
  log?: (message: string) => void;
}

class DiscoveryError extends Error {}

// What a bad TOKEN looks like to jose; anything else (a network failure, a non-200 from the
// key set, a broken discovery document) means the issuer couldn't be reached or read.
const TOKEN_FAULTS = [
  errors.JWTExpired, errors.JWTClaimValidationFailed, errors.JWTInvalid, errors.JWSInvalid,
  errors.JWSSignatureVerificationFailed, errors.JOSEAlgNotAllowed, errors.JOSENotSupported,
  errors.JWKSNoMatchingKey, errors.JWKSMultipleMatchingKeys, errors.JWKInvalid,
] as const;
const isTokenFault = (e: unknown) => TOKEN_FAULTS.some((k) => e instanceof k);

const text = (v: unknown): string | null => (typeof v === "string" && v.trim() ? v.trim() : null);

function claimsOf(p: JWTPayload): SsoClaims | null {
  const sub = text(p.sub);
  if (!sub) return null;
  const email = text(p.email)?.toLowerCase() ?? "";
  return {
    sub,
    email,
    emailVerified: p.email_verified === true && email.includes("@"),
    name: text(p.name),
    preferredUsername: text(p.preferred_username),
  };
}

export function createVerifier(o: VerifierOptions): TokenVerifier {
  const issuer = o.issuer.replace(/\/+$/, "");
  const fetchImpl: FetchLike = o.fetch ?? ((url, init) => fetch(url, init));
  const timeoutMs = o.timeoutMs ?? 5000;
  const log = o.log ?? ((m: string) => console.error(m));
  const verifyOptions = (iss: string) => ({
    issuer: iss,
    algorithms: o.algorithms,
    clockTolerance: o.clockToleranceSec ?? 30,
    requiredClaims: ["sub", "exp", "iat"],
  });

  let keys: Promise<JWTVerifyGetKey> | null = null;
  const discover = async (): Promise<JWTVerifyGetKey> => {
    const url = `${issuer}/.well-known/openid-configuration`;
    const res = await fetchImpl(url, { headers: { accept: "application/json" }, signal: AbortSignal.timeout(timeoutMs) });
    if (!res.ok) throw new DiscoveryError(`discovery at ${url} answered ${res.status}`);
    const doc = (await res.json().catch(() => null)) as { issuer?: unknown; jwks_uri?: unknown } | null;
    if (doc?.issuer !== issuer) throw new DiscoveryError(`discovery at ${url} names issuer ${String(doc?.issuer)}, not ${issuer}`);
    if (typeof doc.jwks_uri !== "string") throw new DiscoveryError(`discovery at ${url} has no jwks_uri`);
    return createRemoteJWKSet(new URL(doc.jwks_uri), {
      timeoutDuration: timeoutMs,
      ...(o.fetch ? { [customFetch]: o.fetch } : {}),
    });
  };
  const productionKeys = (): Promise<JWTVerifyGetKey> => {
    if (!keys) {
      const attempt = discover();
      keys = attempt;
      attempt.catch(() => { if (keys === attempt) keys = null; });   // try again on the next token
    }
    return keys;
  };

  // the dev key file is small and only ever read in development: read it every time, so a key
  // made after the server started works without a restart
  const devKeys = async (file: string): Promise<JWTVerifyGetKey> =>
    createLocalJWKSet(JSON.parse(await readFile(file, "utf8")) as JSONWebKeySet);

  return async (token) => {
    let iss: unknown;
    try { iss = decodeJwt(token).iss; } catch { return null; }
    const dev = o.dev && iss === o.dev.issuer ? o.dev : null;
    if (!dev && iss !== issuer) return null;
    try {
      const getKey = dev ? await devKeys(dev.jwksFile) : await productionKeys();
      const { payload } = await jwtVerify(token, getKey, verifyOptions(dev ? dev.issuer : issuer));
      if (payload.azp !== o.clientId) return null;
      if (payload.typ !== "Bearer") return null;
      return claimsOf(payload);
    } catch (e) {
      if (!isTokenFault(e)) {
        log(`[oidc] could not check a token against ${dev ? `the dev key file ${dev.jwksFile}` : issuer}: ${(e as Error).message}`);
      }
      return null;
    }
  };
}

let configured: TokenVerifier | null = null;

/** The verifier for this server's configuration (config.oidc), made on first use. */
export function configuredVerifier(): TokenVerifier {
  const c = config.oidc;
  configured ??= createVerifier({
    issuer: c.issuer,
    clientId: c.clientId,
    algorithms: c.algorithms,
    dev: c.devIssuer && c.devJwksFile ? { issuer: c.devIssuer, jwksFile: c.devJwksFile } : null,
  });
  return configured;
}
