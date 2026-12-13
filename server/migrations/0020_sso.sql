-- 0020_sso — people sign in through the MQ SSO (Keycloak). The SSO says WHO someone is; this
-- table still says what they may DO (role) and USE (plan). The app sends the SSO's access token
-- as a bearer on every request and the server verifies it (src/oidc.ts); an account is made the
-- first time a person's token is seen (src/identity.ts).
--
--   users.id           unchanged: the uuid every foreign key and row-level security policy uses.
--   users.sso_sub      the SSO's subject (`sub`) for this person: their identity. Unique, never
--                      changes, and the only thing an account is found by.
--   users.sso_seen_at  when a valid SSO access token of this person last reached the server
--                      (written at most once an hour). A personal API token is accepted only
--                      while this is recent (SSO_RECHECK_DAYS), so a token can't outlive the
--                      SSO account behind it.
--   users.email        a copy of the token's `email` claim, refreshed when it changes. Not unique:
--                      the SSO owns email addresses, and a stale copy must never block a sign-in.
--   users.display_name taken from the token's `name` (else `preferred_username`) when the
--                      account is made; the person may change it (POST /me/name). The sign-up
--                      profile (birth date, region, gender) is dropped: an account is a name
--                      and an email.
--   users.role         a new account is a student (that rung is now fixed, since accounts start
--                      on it); users.plan still starts at free.
--
-- Every account made before this is removed, with everything accounts own: their research (by
-- ON DELETE CASCADE), API tokens, and the community's claims, reviews, dissents, submissions and
-- redactions. Configuration stays: the role ladder, plan tiers, feature access and the
-- per-feature / per-item plan rules (their "updated by" is cleared), and the corpus. Sign-in by
-- password and invites go with Better Auth's tables.

-- the community: everything in it was made by an account. TRUNCATE together, because these
-- reference one another (claims ← claim_versions ← global_forms, dissents; submissions ←
-- submission_items, reviews).
TRUNCATE global_forms, dissents, reviews, redactions, claim_versions, claims,
         submission_items, submissions, api_tokens, invites;

-- configuration that only names an account as its last editor keeps the rule, not the name
UPDATE resource_access SET updated_by = NULL WHERE updated_by IS NOT NULL;

-- the accounts; their research schema rows go with them (ON DELETE CASCADE)
DELETE FROM users;

DROP TABLE invites;
DROP TABLE session;
DROP TABLE account;
DROP TABLE verification;

ALTER TABLE users DROP COLUMN email_verified;
ALTER TABLE users DROP COLUMN image;
-- an account is a name and an email: the sign-up profile goes
ALTER TABLE users DROP COLUMN birth_date;
ALTER TABLE users DROP COLUMN region;
ALTER TABLE users DROP COLUMN gender;

-- email is no longer unique: drop whatever unique constraint covers it alone, keep an index
DO $$
DECLARE c text;
BEGIN
  FOR c IN
    SELECT con.conname FROM pg_constraint con
      JOIN pg_attribute a ON a.attrelid = con.conrelid AND a.attnum = ANY (con.conkey)
     WHERE con.conrelid = 'public.users'::regclass AND con.contype = 'u'
       AND a.attname = 'email' AND array_length(con.conkey, 1) = 1
  LOOP
    EXECUTE format('ALTER TABLE public.users DROP CONSTRAINT %I', c);
  END LOOP;
END $$;
CREATE INDEX IF NOT EXISTS idx_users_email ON users (email);

ALTER TABLE users ADD COLUMN sso_sub text NOT NULL;
ALTER TABLE users ADD CONSTRAINT users_sso_sub_key UNIQUE (sso_sub);
ALTER TABLE users ADD COLUMN sso_seen_at timestamptz NOT NULL DEFAULT now();

-- new accounts start as students: the rung must exist and can't be removed or re-ranked
INSERT INTO role_levels (name, rank, label, fixed) VALUES ('student', 10, 'Student', true)
  ON CONFLICT (name) DO UPDATE SET fixed = true;
ALTER TABLE users ALTER COLUMN role SET DEFAULT 'student';
