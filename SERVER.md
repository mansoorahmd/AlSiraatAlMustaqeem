# The research server (`server/`)

The research server. It holds **everything**: the **Qur'an corpus**, **each account's own
research** (private to each account, by row-level security), and the **community**, where research is
published, reviewed, and agreed (its rules: `DESIGN.md` §6). The app and the MCP read and write it
as the signed-in user.

Backed by **Postgres**. The corpus lives in schema `corpus`, loaded from `quran.db` and proven
identical (`CORPUS.md`); every account's research in schema `research`, under row-level security;
accounts and the community in `public`. Access follows one rule: **roles say what you may do, plans
say what you may use and read**, and every published result is seen only by its **audience** (below).

## What's built

- **Schema** — `migrations/` is the source of truth. `0001_init.sql` creates the accounts and the
  community tables (users, claims, claim_versions, global_forms, dissents, submissions,
  submission_items, reviews, redactions) with referential integrity; later migrations add plans,
  resource rules, API tokens, the role ladder and audiences, the research schema under row-level
  security and plan features, and `0020_sso.sql` the SSO identity (`users.sso_sub`,
  `users.sso_seen_at`).
- **Migration runner** — `src/migrate.ts` (forward-only, tracked in `_migrations` by file name,
  idempotent), CLI `src/migrate-cli.ts`.
- **Roles** — `src/roles.ts` (guards: `requireRole(min)`, `requireSession`; 401 unauthenticated,
  403 below the rung) and `src/role-ladder.ts` (the ladder as data, `requireFeature`, audiences).
  Hand-rolled, not a permissions library.
- **Plans** — `src/plans.ts` (the tier ladder), `src/plan-features.ts` (the 28 plan features),
  `src/resource-access.ts` (the rules and their guards).
- **Authentication** — the MQ SSO (Keycloak). `src/oidc.ts` verifies its access tokens,
  `src/identity.ts` finds or makes the account for one, `src/session.ts` resolves every request's
  caller (an SSO token or a personal API token). `src/accounts.ts` holds what an account is: its
  principal, plan and display name.
- **Research** — `src/research/` (below). **Corpus** — `src/corpus/` (below).
  **Community** — `src/submissions.ts`, `src/claims.ts`, `src/ids.ts`.
- **Hosted MCP** — `src/mcp-http.ts` (`MCP.md`).
- **Routes** — `src/app.ts` (below).

### The division of labour

The SSO owns **authentication**: registration, passwords, email verification, two-factor sign-in,
sessions. Our own code owns **authorization** (`users.role`, the plan): a token says who someone
is, and the session middleware reads what they may do straight from the `users` table, never from
the token.

### How accounts are created

People register with the MQ SSO (this server has no sign-up or passwords of its own), and the
app signs them in there (Authorization Code + PKCE, client `mq-research-gate`).

1. **First sign-in makes the account.** The first time a valid access token of a person reaches
   the server, `src/identity.ts` makes their account, keyed by the token's `sub` (`users.sso_sub`):
   a **student on the free plan**, named from the token's `name` (else `preferred_username`).
   Nothing in the token grants a role or a plan. Later sign-ins find the same account by `sub` and
   refresh its email copy when the SSO's changed (`users.email` is a copy, and not unique).
2. **A token whose email isn't verified** (`email_verified` not true) is refused (403) and makes
   no account.
3. **Roles and plans** are given by a maintainer in the app (Admin → People), or `set-plan`.
4. **The first maintainer** signs in to the app once (which makes their account a student), then
   runs `bootstrap <email>` against the database (below). `bootstrap` only promotes an account
   that already exists; with no account for the email it says to sign in first.

## Using it from the app

The whole app is behind sign-in: an anonymous visit goes to the MQ SSO, and comes back signed in.
The **account button in the top bar** opens the account panel (`app/src/components/AccountSheet.tsx`):

- **Your name** — shown and editable (`POST /me/name`); the email is the SSO's.
- **Connect an AI assistant** — mint a personal API token for the MCP (shown once, inside a
  ready-to-paste MCP config), see when each was last used, revoke any.
- **Sign out** — ends the SSO session too.

Maintainers also get an **Admin** tab in the top bar (see "Administering it" below).

If the server can't be reached nothing can be read or written. A banner at the top of the app
says why when it can't read (offline, sign in, or which plan is needed); a locked feature shows a
lock or a read-only note instead of failing.

### Sharing your work

Two paths, both from a signed-in session with the publish role and the `publish` plan feature:

- **Additive kinds** (notes, questions, evidence āyāt) go to `POST /submissions`. Home → *Open
  questions* → the **↑** button beside a question offers it to the community. The button only
  appears for someone who may publish.
- **Competing readings** (a form's or root's meaning) go to `POST /claims`: in the indication
  editor, **◈ Propose to community** on your own reading. It must carry its argument. Selecting a
  community reading shows role-gated **Approve / Object / Establish**.

What's sent is a **frozen snapshot**: editing the note afterwards doesn't change what you
submitted. Submissions are content-addressed, so sending the identical thing twice returns the
same submission rather than duplicating it. Items over 1 MB are rejected — split them.

The share control has three states, remembered in your research (`derived_submissions`):

| | |
|---|---|
| **↑** | never shared — send it |
| **Shared** | shared, unchanged since |
| **Update** | edited since you shared — re-sharing chains to the previous submission via `supersedes`, so a moderator sees a replacement rather than two unrelated items |

### Why bearer tokens, not a cookie

The app keeps the SSO's tokens itself (in `sessionStorage`, renewed silently) and sends the
access token as `Authorization: Bearer …` on every request; the server verifies it every time and
keeps no session of its own. So there is no cookie to scope, no `SameSite` across sites, and no
CORS credentials: the app on `127.0.0.1:8000` and the deployed app on the server's own address
call the server the same way, and so does the MCP with its own kind of bearer (below).

## Routes

| Route | Who |
|---|---|
| `GET /health` | public |
| `GET /me` | any signed-in user (id, email, display name, role, plan, and `features`: what the account may use) |
| `POST /me/name` | any signed-in user (display name) |
| `GET /me/tokens` · `POST /me/tokens` | a signed-in session — list / mint personal API tokens (minting needs plan feature `ai`) |
| `DELETE /me/tokens/:id` | a signed-in session — revoke one of your own |
| `POST /plan` | maintainer — grant/revoke a plan tier by email (the manual stand-in for billing); 409 when more than one account has that email |
| `GET /plan-tiers` | public — the plan ladder (name, rank, label) |
| `PUT /plan-tiers/:name` · `DELETE /plan-tiers/:name` | maintainer — edit the ladder |
| `GET /plan-features` | public — the feature groups and every feature with its `minPlan` |
| `GET /resource-access` | public — every rule `{kind, key, minPlan}` |
| `PUT /resource-access/:kind/:key` | maintainer — `{minPlan: "<tier>" \| "free" \| null}` |
| `DELETE /resource-access/:kind/:key` | maintainer — drop a per-item rule |
| `GET /admin/users` | maintainer — every user with email, name, role, plan and join date |
| `PUT /admin/users/:id/role` | maintainer — `{role}`; won't demote the last maintainer |
| `PUT /admin/users/:id/plan` | maintainer — `{plan, expiresInDays?}` |
| `GET /admin/resources` | maintainer — every translation and lexicon with its rule, unfiltered |
| `GET\|POST /corpus/*` | the Qur'an corpus from Postgres; each route belongs to one plan feature (below) |
| `GET\|PUT\|DELETE /research/*` | any account — **your own research** (`src/research/routes.ts`); writes need the record's plan feature |
| `GET /community/readings` · `GET /claims` · `GET /claims/:id/dissents` | plan feature `community` |
| `POST /divergences` | plan feature `divergences` |
| `POST /submissions` · `POST /claims` | a signed-in session, the **publish** role (researcher by default) and plan feature `publish` — `{…, audience: {minRole, minPlan}}` |
| `GET /submissions` | any account — your outbox |
| `GET /submissions/:id` | its author, or staff |
| `POST /claims/:id/versions/:v/review` · `…/establish` | moderator · maintainer — `{…, audience}` confirms or changes who may see it |
| `GET /roles` · `PUT\|DELETE /roles/:name` | public · maintainer — the role ladder |
| `GET /feature-access` · `PUT /feature-access/:feature` | public · maintainer — publishing's minimum role |
| `/mcp` · `/mcp/:token` | the hosted MCP, with a personal API token (`MCP.md`) |

**Signing in.** Every request carries `Authorization: Bearer …`, of one of two kinds
(`src/session.ts`):

- **The app** sends the MQ SSO's **access token**. The server checks it every time
  (`src/oidc.ts`): signed by the issuer's keys (found through OIDC discovery, RS256), `iss` exactly
  the configured issuer, not expired, `azp` = `mq-research-gate`, `typ` = `Bearer` (an ID token is
  refused). `aud` is not checked. Such a request is a person (`via: "session"`).
- **A headless client — the MCP** — sends a **personal API token**, `mqrg_…`. Tokens are made in
  the app (Account → *Connect an AI assistant*), shown once, stored only as a SHA-256 hash, and
  revocable; a token reads as its user, roles and plan included (`src/api-tokens.ts`). It can
  never publish (`/submissions`, `/claims`), review or establish, administer, or manage tokens:
  those need a person (`requireSession`, and `requireRole` for every staff rung). An AI assistant
  only suggests.

**An API token can't outlive the SSO account.** The server can't ask the SSO whether an account
still exists, so it notes when it last saw each person's valid access token (`users.sso_seen_at`,
written at most once an hour), and an API token is accepted only while that is within
`SSO_RECHECK_DAYS` (7 by default). After that the token answers 401 `sso_stale`, telling the
person to sign in to the app again, which revives it. Both ways a token arrives (the routes and
the hosted MCP) ask the same function, `userForToken`.

**The answers**, on every route, public ones included:

| Request | Answer |
|---|---|
| no bearer | anonymous: a route that needs a sign-in answers 401 |
| a bearer that isn't valid (expired, wrong issuer or client, an ID token, a revoked API token, …) | 401, `WWW-Authenticate: Bearer error="invalid_token"`, `{detail, code: "invalid_token"}`; the app renews its token once and retries, then signs out |
| a valid SSO token whose email isn't verified | 403 `{detail, code: "email_unverified"}` |
| an API token whose owner hasn't signed in for `SSO_RECHECK_DAYS` | 401 `{detail, code: "sso_stale"}` |

**CORS.** The app's origins only (`CORS_ORIGINS`; by default `http://127.0.0.1:8000` and the
server's own public address), no credentials, the `Authorization` and `Content-Type` headers
allowed, `WWW-Authenticate` exposed, preflights cached for ten minutes.

## Access: roles say what you may do, plans say what you may use

Two axes, one question each:

- **Role** — what you may **do** (`requireRole` / `requireFeature`, `src/roles.ts`,
  `src/role-ladder.ts`): publishing needs the role the maintainer chose (researcher by default);
  review `moderator`; establishing and administering `maintainer`. Below it: 401 (signed
  out) or 403 (role too low).
- **Plan** — what you may **use and read** (`requirePlanFeature` / `requireCorpusFeature` /
  `requireResearchFeature`, `src/resource-access.ts`). Below it: 401 if a sign-in is needed, **402**
  if a higher plan is.

Publishing needs both: the publish role and the `publish` plan feature.

**Staff pass every plan gate.** A moderator or maintainer reviews and administers exactly what
plans gate (a moderator has to read the claims they review), so a plan never locks them out,
whatever tier their account holds, and `GET /me` reports every feature as theirs. Learner rungs
(student, scholar, …) are not staff and still need the plan. It is one check, in `canRead`
(`src/resource-access.ts`). Signing in is still required, and an API token still can't use a
staff power.

### The role ladder

Roles are a person's **standing**, and the ladder is **data** (`role_levels`):
`reader 0 · student 10 · researcher 20 · scholar 30 · moderator 80 · maintainer 100`. Four rungs are
**fixed**: reader (the bottom), moderator (review) and maintainer (administer), because the staff
powers hang on them, and student, because every new account starts there. Between reader and
moderator a maintainer adds, renames, re-ranks or removes the other learner rungs (rank 1–79). A higher rank can do everything a lower one can. A principal carries its
role's rank (loaded at sign-in), so every guard is a comparison; an unknown role ranks below everyone.
Which role **publishing** needs is the maintainer's choice (`feature_access`, researcher by default).

### Audiences: who sees a published result

Every published result (a claim version, a submission) carries an **audience**: at least a role
**and** at least a plan (either may be empty), e.g. *scholars and above, on Pro*. The **author
proposes** it when publishing; the **reviewer confirms or changes** it when approving or establishing.
Every read of the community (claims, the group's reading, dissents, reading chips, divergences and
their count) shows a viewer only what their role *and* plan reach. Authors always see their
own; moderators and maintainers see everything, since they review it. The `community` plan feature
(below) still applies to everyone else.

### The plan ladder

The ladder is **data**, in `plan_tiers` — each tier a name, a **rank** and a label — so a
maintainer defines it at runtime, e.g. `free (0) < pro (100) < premium (200)`. A higher rank unlocks
everything a lower one does. `free` is always rank 0. Tier names are free-form, but a tier is only
ever *what's paid for*: standing (student, scholar) is a **role**, and the power to administer
is the `maintainer` **role**.

Every rule fails **closed**: an unknown tier never passes, a missing feature rule reads as `pro`,
and a **lapsed** plan (`plan_expires_at` in the past) counts as `free`. A tier can't be removed
while an account holds it or a rule needs it.

### Plan features and per-item rules

`resource_access (kind, key, min_plan)`. `min_plan` is a tier, `free` (= any signed-in account), or
`NULL` (= public, no sign-in at all). Three kinds:

| kind | key | Guards | Below the tier |
|---|---|---|---|
| `feature` | a plan feature (below) | that feature's routes | corpus reads: 401 / 402; the reader's own records: **read-only** |
| `translation` | resource id | that translation in any result | **left out** — the request still succeeds |
| `lexicon` | source (`lanes_lexicon`, `lisan_ul_arab`, …) | that dictionary's entries on a root page | **left out** |

The **28 plan features** are defined in code (`src/plan-features.ts`), in three groups, each with a
default set by migration 0013 (`links` and `speakers` by 0016, `rules` and `characters` by 0017,
`readings` by 0019):

| Group | Features | Default |
|---|---|---|
| Read-assist tools | `text`, `translations`, `search`, `roots`, `meanings`, `follow-root`, `follow-word`, `echoes`, `similar`, `spelling`, `wazn`, `linkages`, `lens`, `compare`, `readings` | `free` |
| Interaction | `notes`, `indications`, `my-meanings`, `motifs`, `links`, `speakers`, `rules`, `characters` | `pro` |
| Research & publication | `cases`, `publish`, `community`, `divergences`, `ai` | `pro` |

- Every `/corpus` route belongs to one feature (`featureForCorpus`) and answers 401 / 402 by its
  rule. An āyah's links and the rare-links list (`/verses/:key/links`, `/links/exclusive`) belong
  to `lens`; search by grammar (`/construction-search`, `/construction-presets`) to `search`; the
  variant readings (`/readings`, `/readings/summary`, `/verses/:key/readings`, `/verses/:key/readings/as/:transmitter`) to `readings`, which
  also gates the MCP's `get_readings`, `list_readings`, `readings_summary` and `read_ayah_as` (they read as the user). Meanings and translations ride inside other answers too, so a locked one is also filtered
  out of those (`src/corpus/serve.ts`).
- Interaction and research features are the reader's own records. A locked one is **read-only**:
  what they made stays visible, but writes are refused (`featureForResearch` looks only at writes).
- `GET /me` reports `features` (what the account may use); the app shows a lock or a read-only
  note (`FeatureGate`, `PlanLock`, `app/src/lib/features.ts`).
- A new feature needs a line in `plan-features.ts`, its routes in the maps there, and a migration
  that seeds its rule (a missing rule reads as `pro`, so without one a read-assist tool would not
  be free).

A translation or lexicon with no rule of its own needs only what its feature needs. Rules are
cached for 10 s per process: a change applies at once on the instance that made it, and within
10 s on any other.

### Administering it

In the app: sign in as a maintainer and open the **Admin** tab — roles, plan tiers, access (each
plan feature, each translation and dictionary), and people (each user's role and plan, with an
optional expiry, beside their email and join date). The same, scripted:

```bash
npm run access -w @alsiraat/server -- show                         # the ladder + every rule
npm run access -w @alsiraat/server -- tier scholar 200 "Scholar"   # add or change a tier
npm run access -w @alsiraat/server -- tier-remove student          # remove an unused tier
npm run access -w @alsiraat/server -- feature text public          # anyone may read the Qur'an
npm run access -w @alsiraat/server -- feature search free          # any signed-in account
npm run access -w @alsiraat/server -- feature notes pro            # pro or higher
npm run access -w @alsiraat/server -- translation 131 scholar      # translation 131 needs scholar
npm run access -w @alsiraat/server -- translation 131 none         # drop the per-item rule
npm run access -w @alsiraat/server -- lexicon lanes_lexicon scholar  # Lane's lexicon needs scholar

npm run set-plan -w @alsiraat/server -- me@example.org scholar     # grant, no expiry
npm run set-plan -w @alsiraat/server -- me@example.org pro 30      # grant for 30 days
npm run set-plan -w @alsiraat/server -- me@example.org free        # revoke
```

Billing isn't wired yet; the plan grant (Admin tab, `set-plan`, `POST /plan`) is the seam a payment
provider slots into. `GET /me` returns `plan`, `planLabel`, `planRank`, `planExpiresAt`,
`planActive` (= can read the community) and `features`. Never infer "paid" from the tier name.


## Your research, in your account

Every account's research (cases and boards, notes and questions, indications and refinements,
motifs, comparisons, settings, and the outbox of what was published) lives in **one schema,
`research`**, kept apart by **row-level security** (`migrations/0010_research_rls.sql`):

- every row carries its `user_id`, which leads every key and defaults from the request's user;
  deleting an account deletes its research (`ON DELETE CASCADE`)
- RLS is **enabled and forced** on every table, with one policy: a row is visible, and may be
  written, only when its `user_id` is the request's user. With no user bound, nothing is visible
  and nothing can be written.
- requests run as **`mqrg_research`**, a role that is not a superuser and can't bypass RLS (a
  superuser bypasses every policy, forced or not, and the Docker image's database user is one)

**A draft is yours alone.** Unpublished research is reachable only by its owner (and their own AI
assistant, which acts as them with their token). No route reads another person's research, for
moderators and maintainers either; publishing creates a separate, frozen copy for review.

**Binding a request.** Each `/research` request runs in one transaction on one connection:
`SET LOCAL ROLE mqrg_research`, `set_config('app.user_id', <id>, true)` with the id as a bound
parameter taken only from the authenticated principal, and `SET LOCAL search_path TO research`
(`src/research/schema.ts`). All three end with the transaction, so a pooled connection can't carry
them into someone else's request. `research-cloud.test.ts` tries SQL written to reach across accounts
(explicit `WHERE user_id = <other>`, planting or moving rows, `row_security = off`) and every attempt
is refused, and every table in the schema must have RLS enabled and forced.

**What it doesn't stop.** Whoever runs the database server with a superuser login can read the
tables directly, as with any hosted app. Protecting against that would need encryption the server
can't read, which rules out server-side search and the AI boundary on your research.

**The code.** `src/research/store.ts` holds the queries (`ResearchStore`, one per request, over that
request's connection), `routes.ts` the HTTP routes, `serve.ts` the per-request transaction.
No query names a user: row-level security and the `user_id` default do that. Records you write are
stamped with your account id as their author. `server/test/research-store.test.ts` covers what the
research does, `research-cloud.test.ts` the privacy and the AI boundary.

**Saved links and speaker tags** (migration 0016, `research.links` and `research.speech`).
A saved link ties a run of words in one āyah to a run of words in another, with what they share
(the marker it was saved from), a kind (`same-wording`, `defined`, `same-style`, `same-image`,
`refers`, or empty), a note, and a free label that groups links. With only its first end it is a
**lead**: noticed, the other end still to find. A speaker tag says who speaks in a span and to
whom; the corpus does not say, so it is the reader's own reading and lives with their research.
Routes: `/research/links` (filter by `verse`, `chapter`, `status`, `kind`, `label`,
`marker_kind` + `marker_key`), `/research/links/labels`, `/research/links/coverage` (per sūrah,
the āyāt that are an end of a kept link and those with only a lead), `/research/speech`,
`/research/speech/speakers`. `server/test/links-speech.test.ts` covers them.

**Rule checks, characters and mentions** (migration 0017). These record what the reader decides
about places the corpus finds; the corpus lists the places (`POST /corpus/occurrences` with a
scope: a marker, a written shape, or a grammar pattern), the research holds the decisions.

- A **rule** (`research.rules`) is a statement in the reader's words, what would prove it wrong
  (`falsifier`), and the scope it covers. A **mark** (`research.rule_marks`) says of one place
  that it `fits`, is an `exception`, or is `unsure`. `GET /research/rules` lists rules with their
  tally; `GET /research/rules/:id` adds every mark, in Book order; `PUT …/marks` marks up to 6,000
  places at once; `POST …/marks/remove` and `POST …/marks/accept` take marks off and take AI
  suggestions as the reader's own.
- A **character** (`research.characters`) is someone the reader names, with the names and
  titles filed under them (each a scope the corpus can list). A **mention**
  (`research.mentions`) points one place at a character as a `name`, `title`, `description` or
  `pronoun`, and is `potential` until the reader makes it `established`. There is one mention
  per character per place. A place is a word and a `part`: 0 is the word itself, and 1, 2 … is
  that pronoun of the word as the corpus numbers them (migration 0018), so the two pronouns of
  خَلَقْنَـٰكُمْ are two places. Its id is `character|verse|word|part`. `PUT /research/mentions` files up
  to 6,000 places at once (a place already filed keeps its status unless the reader asks for
  `established`); `POST /research/mentions/status`, `/note` and `/remove` are the reader's.
- The same migration gives a speaker tag `listeners` (who else hears) and `basis` (`stated` in
  the text, or `inferred`), and gives a link of kind `tension` ("these two seem to disagree, to
  me") the fields `resolved` and `resolution`: open until the reader settles it and says how.

`server/test/rules-characters.test.ts` covers them.

**Earlier versions and set-aside openers** (migration 0018).

- A **revision** (`research.revisions`) is a text the reader replaced, kept with its date and,
  if they say, why they changed it. Four kinds: `form` (a word form's established meaning on a
  case, target `case|lemma`), `verdict` (a case's verdict, target the case id), `root-meaning`
  (the reader's own meaning for a root) and `indication` (an indication's or a refinement's
  text). The store keeps one as those are saved, never the client. The app saves while the
  reader types, so a text is kept only if it had stood for ten minutes, and one edit keeps one
  revision (`ResearchStore.STOOD_MS`). A case carries `verdictAt`, the time its verdict last
  changed, set by the server whatever the client sends. `GET /research/revisions?kind=&target=`
  lists them newest first; `PUT /research/revisions/:id` sets the reason; `DELETE` removes one.
  They go with the case or the indication they belong to. This replaced `form_revisions`.
- A **set-aside opener** (`research.speech_skips`) is a word the corpus lists as opening speech
  (`GET /corpus/chapters/:id/speech-openers`) that the reader marked "no speech here".
  `GET /research/speech-skips?chapter=`, `PUT /research/speech-skips`, and
  `POST /research/speech-skips/remove`.
- A reference slip on a case may say what kind of work it cites (`sourceKind`: `lexicon`,
  `tafsir`, `narration`, `story`, `other`). It lives in the case document; the app counts what
  a case rests on from it.

`server/test/revisions-parts-skips.test.ts` covers them.

**The AI boundary, on the server.** A request made with an API token (the MCP) may only propose:
records are tagged `ai` and are never primary; nothing is deleted or overwritten; on a case (even
yours) it may add its own items but never touch yours, the verdict, the status or established
meanings; it can't publish, accept its own proposals, or change settings
(`src/research/boundary.ts`). On rule checks and characters it may only suggest: a mark it sends
waits as a suggestion and never replaces the reader's own mark; a mention it files is always
`potential` and never touches one already filed. It can't write a rule or a character,
establish a mention, settle a tension, or say what would prove a case's conclusion wrong. It
may read the reader's earlier versions and set-aside openers, and change neither.

**No file.** Research lives only in the account — there is no research.db, no import or export.
(Migration 0011 removed what existed for files: the `owner` record, and author ids derived from
a file owner's email.) It is backed up with the rest of the database (DEPLOY.md, "Backups").

## The corpus, served from the cloud

The whole Qur'an corpus is served from Postgres at **`/corpus`** (e.g.
`/corpus/verses/2:255?words=true`): verses in every script, words, chapters, roots and forms, lexicons,
linkages, echoes, similar verses, spellings, wazn, the variant readings, and phrase / expression /
free-text search.

Every corpus service is written once, against one `CorpusDb` interface (`corpus-core/src/corpus-db.ts`)
with two drivers — SQLite over `quran.db` (the tests, the parity check), Postgres here
(`src/corpus/pg-corpus.ts`) — and `src/corpus/serve.ts` mounts the shared route builders with the plan
filters. The corpus indexes are built once at startup (`warmCorpus`). The app and the MCP read the
corpus from here; see CORPUS.md for how the copy is loaded and proven identical.

## Configuration

| Env | Default |
|---|---|
| `DATABASE_URL` | `postgres://postgres:researchgate@localhost:5432/researchgate` |
| `REMOTE_PORT` / `REMOTE_BASE_URL` | `8100` / `http://localhost:8100` |
| `CORS_ORIGINS` | `http://127.0.0.1:8000` (the local app); the server's own address is always allowed too |
| `OIDC_ISSUER` | `https://auth.mqadmin.site/realms/mq`: the SSO whose access tokens are accepted, exactly as in their `iss` |
| `OIDC_CLIENT_ID` | `mq-research-gate`: a token's `azp` must be this |
| `OIDC_ALGORITHMS` | `RS256` (comma-separated) |
| `SSO_RECHECK_DAYS` | `7`: an API token works only while its owner signed in through the SSO this recently |
| `OIDC_DEV_ISSUER` / `OIDC_DEV_JWKS_FILE` | unset. Development and tests only: also accept tokens from this issuer, verified against the public keys in this file (`server/scripts/ui-test-account.ts` makes both) |
| `NODE_ENV` | `production` makes the server **refuse to start** on an unsafe environment: no `DATABASE_URL`, a non-https `REMOTE_BASE_URL` or `OIDC_ISSUER`, or an `OIDC_DEV_*` variable set |

**Deploying:** see [`DEPLOY.md`](DEPLOY.md) — one VPS with Docker (Postgres, this server, Caddy for
HTTPS), the corpus load, the first maintainer, backups.

## Running it

```bash
npm install                      # plain install; no flags needed

createdb researchgate            # or: psql -U postgres -c 'CREATE DATABASE researchgate'
npm run server:migrate           # apply every migration not yet applied
npm run corpus:migrate           # load quran.db into the corpus schema (CORPUS.md)

# verify against YOUR server (the unit tests run on PGlite, not real Postgres):
npm run smoke -w @alsiraat/server

# watch the claim spine work end to end — propose, review, establish, dissent.
# It creates temporary people (the majority rule needs several moderators) and cleans
# up after itself; server:demo:keep leaves the rows so you can inspect them.
npm run server:demo

npm run server:dev               # http://localhost:8100/health

# the first maintainer: sign in to the app once with the MQ SSO (that makes your account),
# then promote it out of band:
npm run bootstrap -w @alsiraat/server -- you@example.org
```

The server does **not** apply migrations when it starts in development; run `npm run
server:migrate` after pulling a change that adds one. The Docker deployment applies them on start.

Tests use **PGlite** (Postgres compiled to WASM, in-process) — no server needed:
`npm test -w @alsiraat/server`. They need no network either: `test/fixtures/sso-fixture.ts` stands
in for the SSO (a local key, its JWKS and discovery document, tokens signed like Keycloak's), and
`test/sso.test.ts` covers the verifier, the middleware, first-sight accounts and the API-token
recheck.

**Seeing the signed-in app locally without the SSO:** `npx tsx server/scripts/ui-test-account.ts
create <file>` makes a throwaway maintainer and a dev-issuer token for it, and writes to `<file>`
the sessionStorage entry the app reads as a signed-in user, plus the two `OIDC_DEV_*` variables
to start the dev server with. `… remove` deletes the account.
