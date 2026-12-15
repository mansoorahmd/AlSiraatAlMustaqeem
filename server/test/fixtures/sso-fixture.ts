// A stand-in for the MQ SSO, with no network: a locally generated RS256 key, its JWKS, an OIDC
// discovery document served through an injected fetch, and access tokens signed the way Keycloak
// signs them (typ "Bearer", azp the client, email and email_verified).

import { exportJWK, generateKeyPair, SignJWT, type CryptoKey, type JSONWebKeySet, type JWTPayload } from "jose";
import { createVerifier, type FetchLike, type TokenVerifier } from "../../src/oidc.js";

export const ISSUER = "https://sso.test/realms/mq";
export const CLIENT = "mq-research-gate";
const JWKS_URI = `${ISSUER}/protocol/openid-connect/certs`;

export interface SsoFixture {
  /** the issuer's JWKS (one key, kid "k1") */
  jwks: JSONWebKeySet;
  /** serves discovery and the JWKS; counts the calls; `down` makes every call fail */
  fetch: FetchLike & { calls: string[]; down: boolean };
  /** an access token for `sub`, with any claim overridden or removed (undefined) */
  token(sub: string, claims?: Record<string, unknown>, opts?: TokenOptions): Promise<string>;
  /** a verifier pointed at this issuer, reporting unreachable-issuer problems into `logged` */
  verifier: TokenVerifier;
  logged: string[];
}

export interface TokenOptions {
  iss?: string;
  kid?: string;
  /** sign with another key (e.g. one the issuer never published) */
  key?: CryptoKey;
  /** seconds from now; negative = already expired */
  expiresIn?: number;
}

export async function newKey(): Promise<{ privateKey: CryptoKey; publicJwk: Record<string, unknown> }> {
  const { privateKey, publicKey } = await generateKeyPair("RS256", { extractable: true });
  return { privateKey, publicJwk: { ...(await exportJWK(publicKey)), alg: "RS256", use: "sig" } };
}

/** Sign an access token shaped like Keycloak's. */
export async function signAccessToken(
  key: CryptoKey, kid: string, iss: string, sub: string, claims: Record<string, unknown> = {}, expiresIn = 300,
): Promise<string> {
  const now = Math.floor(Date.now() / 1000);
  const body: JWTPayload = {
    typ: "Bearer", azp: CLIENT, email: `${sub}@example.org`, email_verified: true,
    name: `Person ${sub}`, preferred_username: sub, ...claims,
  };
  for (const k of Object.keys(body)) if (body[k] === undefined) delete body[k];
  return new SignJWT(body)
    .setProtectedHeader({ alg: "RS256", kid, typ: "JWT" })
    .setIssuer(iss).setSubject(sub).setIssuedAt(now - 5).setExpirationTime(now + expiresIn)
    .sign(key);
}

export async function ssoFixture(): Promise<SsoFixture> {
  const { privateKey, publicJwk } = await newKey();
  const jwks: JSONWebKeySet = { keys: [{ ...publicJwk, kid: "k1" }] };
  const calls: string[] = [];
  const fetch = Object.assign(async (url: string) => {
    calls.push(url);
    if (fetch.down) throw new TypeError("fetch failed");
    if (url === `${ISSUER}/.well-known/openid-configuration`) return Response.json({ issuer: ISSUER, jwks_uri: JWKS_URI });
    if (url === JWKS_URI) return Response.json(jwks);
    return new Response("not found", { status: 404 });
  }, { calls, down: false });
  const logged: string[] = [];
  return {
    jwks,
    fetch,
    logged,
    token: (sub, claims = {}, o = {}) =>
      signAccessToken(o.key ?? privateKey, o.kid ?? "k1", o.iss ?? ISSUER, sub, claims, o.expiresIn ?? 300),
    verifier: createVerifier({
      issuer: ISSUER, clientId: CLIENT, algorithms: ["RS256"], fetch, log: (m) => logged.push(m),
    }),
  };
}
