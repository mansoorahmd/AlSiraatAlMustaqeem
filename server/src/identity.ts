// From a verified SSO token to our account. The SSO's subject (`sub`) is the identity; the
// account (users.id, the uuid every foreign key and row-level security uses) is found by it,
// never by email.
//
// First sight makes the account: a student on the free plan (the column defaults), named from
// the token's `name`, else `preferred_username`. Nothing about the token grants a role or a plan;
// a maintainer changes those in Admin → People. Later sights refresh the email copy when the
// SSO's changed, and note that the person was seen (users.sso_seen_at, at most once an hour),
// which keeps their personal API tokens working (api-tokens.ts).

import type { SqlRunner } from "./migrate.js";
import type { SsoClaims } from "./oidc.js";

/** sso_seen_at is rewritten only when older than this, so reads don't turn into writes. */
export const SEEN_EVERY = "1 hour";

/** The account for this SSO subject, made on first sight. Returns users.id. */
export async function userForSso(
  r: SqlRunner,
  claims: Pick<SsoClaims, "sub" | "email" | "name" | "preferredUsername">,
): Promise<string> {
  const email = claims.email.trim().toLowerCase();
  const found = (await r.query(
    `SELECT id, email, sso_seen_at < now() - interval '${SEEN_EVERY}' AS due FROM users WHERE sso_sub = $1`,
    [claims.sub]))[0];
  if (found) {
    if (found.email !== email || found.due) {
      await r.query(
        `UPDATE users SET email = $2, sso_seen_at = now(),
                updated_at = CASE WHEN email <> $2 THEN now() ELSE updated_at END
          WHERE id = $1`, [found.id, email]);
    }
    return String(found.id);
  }

  const name = (claims.name || claims.preferredUsername || "").trim().slice(0, 120);
  const made = await r.query(
    `INSERT INTO users (sso_sub, email, display_name) VALUES ($1, $2, $3)
     ON CONFLICT (sso_sub) DO NOTHING RETURNING id`, [claims.sub, email, name]);
  if (made[0]) return String(made[0].id);
  // another request made it first (two tabs signing in at once): use that one
  const raced = (await r.query("SELECT id FROM users WHERE sso_sub = $1", [claims.sub]))[0];
  if (!raced) throw new Error("the account for this sign-in could not be made");
  return String(raced.id);
}
