-- ============================================================
-- 071_contacts_external_id.sql — external identity for synced contacts
--
-- Adds `contacts.external_id`, the caller's own stable id for a
-- contact (for Aerelle Connect: the Aerelle member doc id). It lets an
-- integration upsert the same person idempotently even when their
-- phone changes, which phone-only find-or-create can't do.
--
--   - Nullable: dashboard- and webhook-created contacts have no
--     external id; only synced ones carry it.
--   - Unique per account (partial, WHERE external_id IS NOT NULL) so a
--     given external id maps to exactly one contact in an account, and
--     NULLs don't collide. This is the upsert conflict target used by
--     the POST /api/v1/contacts/sync endpoint.
--
-- Idempotent — safe to run multiple times.
-- ============================================================

ALTER TABLE contacts ADD COLUMN IF NOT EXISTS external_id text;

CREATE UNIQUE INDEX IF NOT EXISTS contacts_account_external_id_idx
  ON contacts (account_id, external_id)
  WHERE external_id IS NOT NULL;
