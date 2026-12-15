// The Qur'an corpus, served from Postgres at /corpus — by the corpus route code
// (corpus-core/src/routes/*), over the corpus services (corpus-core/src/corpus-services.ts), through the
// Postgres driver (pg-corpus.ts). The tests and the parity check run the same routes over
// quran.db, so Postgres is proven to answer exactly as the source file does.
//
// The one Postgres-side difference is entitlement: translations and dictionaries whose resource rule
// the caller's plan doesn't reach are left out (resource-access.ts). The corpus as a whole is
// gated before this app, by requireResource("corpus").

import { Hono, type Context } from "hono";
import type { SqlRunner } from "../migrate.js";
import type { Env } from "../roles.js";
import { itemFilter } from "../resource-access.js";
import { HttpError } from "../../../corpus-core/src/content.js";
import type { CorpusServices, Entitlements } from "../../../corpus-core/src/corpus-services.js";
import { contentRoutes } from "../../../corpus-core/src/routes/content.js";
import { rootRoutes } from "../../../corpus-core/src/routes/roots.js";
import { similarityRoutes } from "../../../corpus-core/src/routes/similarity.js";
import { echoRoutes } from "../../../corpus-core/src/routes/echoes.js";
import { linkRoutes } from "../../../corpus-core/src/routes/links.js";
import { constructionRoutes } from "../../../corpus-core/src/routes/constructions.js";
import { toolRoutes } from "../../../corpus-core/src/routes/tools.js";
import { corpusRoutes as versionRoutes } from "../../../corpus-core/src/routes/corpus.js";
import { readingRoutes } from "../../../corpus-core/src/routes/readings.js";

/**
 * `access` is the runner holding the resource rules and plan tiers (the public schema). Omit it
 * and nothing is filtered — how the parity check mounts the same app over each driver.
 */
export function corpusApp(svc: CorpusServices, access?: SqlRunner): Hono<Env> {
  const user = (c: Context) => (c as unknown as Context<Env>).get("user");
  const ent: Entitlements = !access ? {} : {
    translations: async (c) => {
      const f = await itemFilter(access, user(c), "translation");
      return (id: number) => f(id);
    },
    lexicons: async (c) => {
      const f = await itemFilter(access, user(c), "lexicon");
      return (source: string) => f(source);
    },
  };

  const app = new Hono<Env>();
  // typed errors → { detail } with the right status
  app.onError((err, c) => {
    if (err instanceof HttpError) return c.json({ detail: err.message }, err.status as 400);
    console.error(err);
    return c.json({ detail: "internal error" }, 500);   // the details go to the log, not the caller
  });
  app.route("/", contentRoutes(svc, ent));
  app.route("/", rootRoutes(svc, ent));
  app.route("/", similarityRoutes(svc));
  app.route("/", echoRoutes(svc));
  app.route("/", linkRoutes(svc));
  app.route("/", constructionRoutes(svc));
  app.route("/", toolRoutes(svc));
  app.route("/", versionRoutes(svc));
  app.route("/", readingRoutes(svc));
  return app;
}
