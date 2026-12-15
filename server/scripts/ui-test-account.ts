// A throwaway maintainer for looking at the signed-in app in an offscreen window, without the
// real SSO. It uses the server's DEVELOPMENT issuer (src/oidc.ts): a local RS256 key whose
// public half the dev server trusts beside the real SSO, so a token signed with it is accepted
// exactly as a Keycloak access token would be. Development only — production refuses the dev
// issuer (config.ts deployProblems).
//
//   npx tsx server/scripts/ui-test-account.ts create <file>
//   npx tsx server/scripts/ui-test-account.ts remove
//
// `create` makes (once) the key under server/.dev-oidc/ (gitignored) with its public JWKS, makes
// the maintainer account (sub "dev:ui-test-maintainer"), signs an access token valid for 8 hours,
// and writes to <file> a JSON object, never printed:
//   storageKey    the sessionStorage key oidc-client-ts keeps a signed-in user under
//                 (`oidc.user:<authority>:<client_id>`)
//   storageValue  the string it stores there (User.toStorageString's shape), so a window that
//                 sets it before the app loads opens signed in
//   devEnv        the two variables the dev server must be started with to trust the key
// `remove` deletes the account (its research goes with it).

import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { exportJWK, generateKeyPair, importJWK, SignJWT, type CryptoKey, type JWK } from "jose";
import { pool, corpusPool, pgRunner } from "../src/db.js";
import { PRODUCTION_ISSUER } from "../src/config.js";

const DIR = resolve(dirname(fileURLToPath(import.meta.url)), "..", ".dev-oidc");
const KEY_FILE = join(DIR, "key.json");
const JWKS_FILE = join(DIR, "jwks.json");
const KID = "ui-test-1";
/** never fetched: the dev server reads the keys from JWKS_FILE */
const DEV_ISSUER = process.env.OIDC_DEV_ISSUER?.trim() || "https://dev-issuer.invalid/realms/mq";
/** what the app's UserManager is configured with (app: VITE_OIDC_ISSUER, VITE_OIDC_CLIENT_ID) */
const AUTHORITY = process.env.VITE_OIDC_ISSUER?.trim() || PRODUCTION_ISSUER;
const CLIENT_ID = process.env.VITE_OIDC_CLIENT_ID?.trim() || "mq-research-gate";

const SUB = "dev:ui-test-maintainer";
const EMAIL = "ui-test-maintainer@example.test";
const NAME = "UI test";
const LIFETIME = 8 * 60 * 60;

/** The dev signing key, made on first use. */
async function devKey(): Promise<CryptoKey> {
  if (!existsSync(KEY_FILE) || !existsSync(JWKS_FILE)) {
    mkdirSync(DIR, { recursive: true });
    const { privateKey, publicKey } = await generateKeyPair("RS256", { extractable: true });
    writeFileSync(KEY_FILE, JSON.stringify({ ...(await exportJWK(privateKey)), kid: KID, alg: "RS256" }), { mode: 0o600 });
    writeFileSync(JWKS_FILE, JSON.stringify({ keys: [{ ...(await exportJWK(publicKey)), kid: KID, alg: "RS256", use: "sig" }] }, null, 2));
  }
  return (await importJWK(JSON.parse(readFileSync(KEY_FILE, "utf8")) as JWK, "RS256")) as CryptoKey;
}

const [cmd, out] = process.argv.slice(2);
try {
  if (cmd === "create") {
    if (!out) throw new Error("name a file for the sign-in (create <file>)");
    const key = await devKey();

    const [u] = await pgRunner.query(
      `INSERT INTO users (sso_sub, email, display_name, role) VALUES ($1, $2, $3, 'maintainer')
       ON CONFLICT (sso_sub) DO UPDATE SET role = 'maintainer', sso_seen_at = now(), updated_at = now()
       RETURNING id`, [SUB, EMAIL, NAME]);

    const now = Math.floor(Date.now() / 1000);
    const exp = now + LIFETIME;
    const person = { email: EMAIL, email_verified: true, name: NAME, preferred_username: "ui-test" };
    const sign = (claims: Record<string, unknown>) => new SignJWT(claims)
      .setProtectedHeader({ alg: "RS256", kid: KID, typ: "JWT" })
      .setIssuer(DEV_ISSUER).setSubject(SUB).setIssuedAt(now).setExpirationTime(exp)
      .sign(key);
    // shaped like Keycloak's: the access token is typ Bearer for this client (azp); the ID token
    // (typ ID, aud the client) only rides along in the stored user, as it would after a sign-in
    const accessToken = await sign({ typ: "Bearer", azp: CLIENT_ID, scope: "openid profile email", ...person });
    const idToken = await sign({ typ: "ID", azp: CLIENT_ID, aud: CLIENT_ID, ...person });

    // oidc-client-ts: UserManager._userStoreKey is `user:${authority}:${client_id}`, and
    // WebStorageStateStore prefixes "oidc."; the value is User.toStorageString()
    const storageKey = `oidc.user:${AUTHORITY}:${CLIENT_ID}`;
    const storageValue = JSON.stringify({
      id_token: idToken,
      session_state: null,
      access_token: accessToken,
      token_type: "Bearer",
      scope: "openid profile email",
      profile: { sub: SUB, iss: DEV_ISSUER, aud: CLIENT_ID, exp, iat: now, ...person },
      expires_at: exp,
    });
    const devEnv = { OIDC_DEV_ISSUER: DEV_ISSUER, OIDC_DEV_JWKS_FILE: JWKS_FILE };
    writeFileSync(out, JSON.stringify({ storageKey, storageValue, devEnv }, null, 2), { mode: 0o600 });
    console.log(`created ${EMAIL} (maintainer, id ${String(u!.id)}); the sign-in, valid 8 hours, is in ${out}`);
    console.log(`start the dev server with ${Object.entries(devEnv).map(([k, v]) => `${k}=${v}`).join(" ")}`);
  } else if (cmd === "remove") {
    const u = (await pgRunner.query("SELECT id FROM users WHERE sso_sub = $1", [SUB]))[0];
    if (u) {
      // an access rule it set is kept, just unattributed; its research goes with it (ON DELETE CASCADE)
      await pgRunner.query("UPDATE resource_access SET updated_by = NULL WHERE updated_by = $1", [u.id]);
      await pgRunner.query("DELETE FROM users WHERE id = $1", [u.id]);
    }
    console.log(`removed ${u ? 1 : 0} account(s)`);
  } else {
    console.log("usage: create <file> | remove");
  }
} finally {
  await pool.end(); await corpusPool.end();
}
