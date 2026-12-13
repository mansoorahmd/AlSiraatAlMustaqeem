// The first maintainer. Roles are changed in the app (Admin → People), which needs a maintainer,
// so the first one is made here, directly against the database — a deliberate out-of-band act,
// not an HTTP route. Accounts come only from the SSO: sign in to the app once (that makes your
// account, a student), then promote it:
//
//   npm run bootstrap -w @alsiraat/server -- me@example.org

import { pool, pgRunner } from "./db.js";
import { userIdByEmail, AccountLookupError } from "./accounts.js";

const [email] = process.argv.slice(2);

try {
  if (!email?.includes("@")) throw new Error("usage: bootstrap <email>");
  let id: string;
  try {
    id = await userIdByEmail(pgRunner, email);
  } catch (e) {
    if (e instanceof AccountLookupError && e.status === 404) {
      throw new Error(`no account has the email ${email.trim().toLowerCase()} yet — sign in to the app with it first, then run this again`);
    }
    throw e;
  }
  const [u] = await pgRunner.query(
    "UPDATE users SET role = 'maintainer', updated_at = now() WHERE id = $1 RETURNING email, role", [id]);
  console.log(`✔ ${String(u!.email)} is now ${String(u!.role)}  (id ${id})`);
  console.log("  Reload the app: the Admin tab is there.");
} catch (e) {
  console.error(`bootstrap: ${(e as Error).message}`);
  process.exitCode = 1;
} finally {
  await pool.end();
}
