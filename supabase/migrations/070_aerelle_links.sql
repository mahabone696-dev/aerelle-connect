-- ============================================================
-- 070_aerelle_links.sql — Aerelle entitlement mirror
--
-- One row per Connect user, linking them to their Aerelle identity
-- and caching the studio's plan. This is how Connect gates premium
-- *after* login: the SSO handoff token (src/lib/auth/sso-handoff.ts)
-- proves entitlement once, at the moment of sign-in, but a dashboard
-- session then lives for hours — so premium-gated API routes read
-- this table rather than re-minting a token on every call.
--
-- Source of truth is Aerelle. The studio's plan lives on the Aerelle
-- side (studios/{sid}.plan, server-write-only in firestore.rules) and
-- rides into Connect inside the signed handoff token. This table is a
-- cache of that fact, refreshed on every handoff.
--
-- RLS / security (the crux of the model)
--   - SELECT: a user may read their OWN row — the dashboard needs to
--     know "am I premium" to show/hide features.
--   - No INSERT/UPDATE/DELETE policy for `authenticated`. The row is
--     written ONLY by the service role, inside the `/auth/handoff`
--     exchange, from claims in a token signed by Aerelle. A user can
--     therefore never grant themselves premium by writing this table —
--     the same reason `studios/{sid}.plan` is server-write-only on the
--     Aerelle side. Service role bypasses RLS, so it needs no policy.
--
-- Idempotent — safe to run multiple times.
-- ============================================================

CREATE TABLE IF NOT EXISTS aerelle_links (
  user_id         uuid PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE,
  account_id      uuid NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  -- Aerelle's stable identifiers (text — they're Firebase ids, not uuids).
  aerelle_user_id text NOT NULL,
  studio_id       text,
  -- Cached plan. CHECK keeps the vocabulary closed; widening it later
  -- (e.g. a 'trial' tier) is a one-line migration.
  plan            text NOT NULL DEFAULT 'free' CHECK (plan IN ('free', 'premium')),
  linked_at       timestamptz NOT NULL DEFAULT now(),
  updated_at      timestamptz NOT NULL DEFAULT now()
);

-- Reverse lookup: "which Connect user is this Aerelle account?" — used
-- by a future Aerelle→Connect billing webhook to refresh plan on change.
CREATE INDEX IF NOT EXISTS aerelle_links_aerelle_user_id_idx
  ON aerelle_links (aerelle_user_id);
CREATE INDEX IF NOT EXISTS aerelle_links_account_id_idx
  ON aerelle_links (account_id);

ALTER TABLE aerelle_links ENABLE ROW LEVEL SECURITY;

-- SELECT own row only.
DROP POLICY IF EXISTS aerelle_links_select ON aerelle_links;
CREATE POLICY aerelle_links_select ON aerelle_links FOR SELECT
  USING (user_id = auth.uid());

-- Intentionally NO write policies: service-role only (see header).

-- Keep updated_at fresh on every refresh (reuses the shared helper).
DROP TRIGGER IF EXISTS set_updated_at ON aerelle_links;
CREATE TRIGGER set_updated_at BEFORE UPDATE ON aerelle_links
  FOR EACH ROW EXECUTE FUNCTION update_updated_at_column();
