// Accounts: who a user is and what they hold. The SSO says who someone is (identity.ts makes the
// account on first sign-in); everything here is ours — the role, the plan and the display name.

import type { SqlRunner } from "./migrate.js";
import type { Role } from "./roles.js";
import { FREE, loadTiers, TierError } from "./plans.js";

/** The authorization facts for a user, plus who they are (for the account panel). */
export async function loadPrincipal(
  r: SqlRunner,
  userId: string,
): Promise<{
  id: string; role: Role; roleRank: number; email: string; displayName: string;
  plan: string; planExpiresAt: string | null;
} | null> {
  // the role's rank comes with it, so every guard afterwards is a comparison (roles.ts)
  const rows = await r.query(
    `SELECT u.id, u.role, rl.rank AS role_rank, u.email, u.display_name, u.plan, u.plan_expires_at
       FROM users u JOIN role_levels rl ON rl.name = u.role WHERE u.id = $1`,
    [userId]);
  const u = rows[0] as {
    id: string; role: string; role_rank: number; email: string; display_name: string | null;
    plan: string; plan_expires_at: string | Date | null;
  } | undefined;
  if (!u) return null;
  return {
    id: u.id, role: u.role, roleRank: Number(u.role_rank),
    email: u.email, displayName: u.display_name ?? "",
    // users.plan is a foreign key into plan_tiers, so it is always a real tier
    plan: u.plan || FREE,
    planExpiresAt: u.plan_expires_at == null ? null : new Date(u.plan_expires_at).toISOString(),
  };
}

/**
 * A duration in whole days, 1–36500, or null for "no expiry". Anything else is refused (422)
 * rather than reaching Postgres as `interval 'NaN days'` — and it goes in as a parameter.
 */
export function expiryDays(v: unknown): number | null {
  if (v === undefined || v === null || v === "") return null;
  const n = typeof v === "number" ? v : Number(v);
  if (!Number.isInteger(n) || n < 1 || n > 36500) {
    throw new TierError("expiresInDays must be a whole number of days from 1 to 36500 (or omitted)", 422);
  }
  return n;
}

/**
 * Grant or revoke a plan. A maintainer act (route guard / CLI), never self-service.
 * `expiresInDays` null = no expiry (a manual grant that never lapses); setting plan 'free'
 * clears any expiry.
 */
export async function setPlan(
  r: SqlRunner,
  opts: { userId: string; plan: string; expiresInDays?: number | null },
): Promise<void> {
  const tiers = await loadTiers(r);
  if (!tiers.has(opts.plan)) {
    throw new TierError(`unknown plan tier: ${opts.plan} (tiers: ${[...tiers.keys()].join(", ")})`, 422);
  }
  const days = opts.plan === FREE ? null : expiryDays(opts.expiresInDays);
  await r.query(
    `UPDATE users SET plan = $1, updated_at = now(),
            plan_expires_at = CASE WHEN $3::int IS NULL THEN NULL ELSE now() + make_interval(days => $3::int) END
      WHERE id = $2`,
    [opts.plan, opts.userId, days],
  );
}

export class AccountLookupError extends Error {
  constructor(message: string, readonly status: 404 | 409) { super(message); }
}

/**
 * Resolve a user id from an email (for the CLIs and POST /plan, which take one). Emails are a
 * copy of the SSO's and are not unique, so more than one account with the address is refused
 * (409) rather than guessed; the Admin screen, which works by account, settles those.
 */
export async function userIdByEmail(r: SqlRunner, email: string): Promise<string> {
  const address = email.trim().toLowerCase();
  const rows = await r.query("SELECT id FROM users WHERE email = $1 LIMIT 2", [address]);
  if (!rows.length) throw new AccountLookupError(`no account for ${address} — they must sign in to the app once first`, 404);
  if (rows.length > 1) {
    throw new AccountLookupError(`more than one account has the email ${address} — choose the person in Admin → People instead`, 409);
  }
  return String(rows[0]!.id);
}

/** Let a signed-in reader set their own display name. */
export async function setDisplayName(r: SqlRunner, userId: string, name: string): Promise<void> {
  await r.query("UPDATE users SET display_name = $1, updated_at = now() WHERE id = $2",
    [name.trim().slice(0, 120), userId]);
}
