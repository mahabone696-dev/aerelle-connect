// ============================================================
// Contact sync — idempotent upsert by external id.
//
// Backs POST /api/v1/contacts/sync, the endpoint Aerelle calls to push
// a studio's members into Connect. Unlike the phone find-or-create of
// POST /api/v1/contacts, this keys on the caller's own `external_id`
// (the Aerelle member doc id, migration 071), so re-syncing the same
// member is stable even if their phone changed.
//
// Pure helpers (normalizeSyncContact, parseSyncBody) are unit-tested;
// the upsert does I/O and delegates phone sanitize/dedupe/race handling
// to the shared findOrCreateContact so a synced contact is identical to
// any other.
// ============================================================

import type { SupabaseClient } from '@supabase/supabase-js';

import {
  findOrCreateContact,
  ContactError,
  type ContactInput,
} from './contacts';
import { parseInternationalPhone } from '@/lib/whatsapp/phone-utils';

/** Most members a single sync call may carry. Aerelle chunks past this. */
export const MAX_SYNC_BATCH = 100;

const MAX_EXTERNAL_ID = 128;
const MAX_FIELD = 256;

export interface SyncContactInput extends ContactInput {
  /** The caller's stable id for this contact (Aerelle member doc id). */
  externalId: string;
}

function trimTo(value: unknown, max: number): string | undefined {
  if (typeof value !== 'string') return undefined;
  const t = value.trim();
  if (!t) return undefined;
  return t.slice(0, max);
}

export type NormalizeResult =
  | { ok: true; value: SyncContactInput }
  | { ok: false; error: string };

/**
 * Validate + normalize one raw sync item. Requires `external_id` and
 * `phone`; name/email/company are optional. Phone *format* is checked
 * later (during upsert) so this stays pure. Unknown keys are dropped.
 */
export function normalizeSyncContact(raw: unknown): NormalizeResult {
  if (!raw || typeof raw !== 'object') {
    return { ok: false, error: 'item must be an object' };
  }
  const r = raw as Record<string, unknown>;

  const externalId = trimTo(r.external_id, MAX_EXTERNAL_ID);
  if (!externalId) return { ok: false, error: "'external_id' is required" };

  const phone = trimTo(r.phone, MAX_FIELD);
  if (!phone) return { ok: false, error: "'phone' is required" };

  return {
    ok: true,
    value: {
      externalId,
      phone,
      name: trimTo(r.name, MAX_FIELD) ?? null,
      email: trimTo(r.email, MAX_FIELD) ?? null,
      company: trimTo(r.company, MAX_FIELD) ?? null,
    },
  };
}

export type ParseResult =
  | { ok: true; items: SyncContactInput[] }
  | { ok: false; error: string };

/**
 * Parse the request body: `{ contacts: [...] }`, 1..MAX_SYNC_BATCH
 * items. On the first bad item, fail with its index so the caller can
 * fix the payload (the whole batch is rejected — a malformed payload is
 * a caller bug, distinct from a per-row upsert failure at runtime).
 */
export function parseSyncBody(body: unknown): ParseResult {
  if (!body || typeof body !== 'object') {
    return { ok: false, error: 'Request body must be a JSON object' };
  }
  const contacts = (body as Record<string, unknown>).contacts;
  if (!Array.isArray(contacts)) {
    return { ok: false, error: "'contacts' must be an array" };
  }
  if (contacts.length === 0) {
    return { ok: false, error: "'contacts' must not be empty" };
  }
  if (contacts.length > MAX_SYNC_BATCH) {
    return {
      ok: false,
      error: `'contacts' must not exceed ${MAX_SYNC_BATCH} items per call`,
    };
  }

  const items: SyncContactInput[] = [];
  for (let i = 0; i < contacts.length; i++) {
    const res = normalizeSyncContact(contacts[i]);
    if (!res.ok) {
      return { ok: false, error: `contacts[${i}]: ${res.error}` };
    }
    items.push(res.value);
  }
  return { ok: true, items };
}

export type SyncStatus = 'created' | 'updated' | 'linked';

export interface SyncRowResult {
  external_id: string;
  id?: string;
  status?: SyncStatus;
  error?: string;
}

/**
 * Upsert one synced contact. external-id-first:
 *   - a row already carrying this external_id → update its fields.
 *   - otherwise delegate to findOrCreateContact (phone dedupe + race
 *     backstop), then stamp external_id onto the result. A pre-existing
 *     phone match is thereby adopted ('linked'); a brand-new row is
 *     'created'.
 */
export async function upsertSyncedContact(
  db: SupabaseClient,
  accountId: string,
  auditUserId: string,
  input: SyncContactInput,
): Promise<{ id: string; status: SyncStatus }> {
  const { data: existing, error: lookupError } = await db
    .from('contacts')
    .select('id')
    .eq('account_id', accountId)
    .eq('external_id', input.externalId)
    .maybeSingle();
  if (lookupError) {
    console.error('[api/v1/contacts/sync] lookup error:', lookupError);
    throw new ContactError('Failed to look up contact', 500);
  }

  if (existing?.id) {
    const sanitized = parseInternationalPhone(input.phone);
    if (!sanitized) {
      throw new ContactError(
        "'phone' must be an international phone number with a leading + and country code (e.g. +14155550123)",
        400,
      );
    }
    const { error: updateError } = await db
      .from('contacts')
      .update({
        phone: sanitized,
        name: input.name ?? sanitized,
        email: input.email ?? null,
        company: input.company ?? null,
      })
      .eq('account_id', accountId)
      .eq('id', existing.id as string);
    if (updateError) {
      console.error('[api/v1/contacts/sync] update error:', updateError);
      throw new ContactError('Failed to update contact', 500);
    }
    return { id: existing.id as string, status: 'updated' };
  }

  // No external-id row yet: reuse the shared phone find-or-create, then
  // link it. `created` distinguishes a new row from an adopted phone match.
  const { id, created } = await findOrCreateContact(db, accountId, auditUserId, {
    phone: input.phone,
    name: input.name,
    email: input.email,
    company: input.company,
  });

  const { error: linkError } = await db
    .from('contacts')
    .update({ external_id: input.externalId })
    .eq('account_id', accountId)
    .eq('id', id);
  if (linkError) {
    console.error('[api/v1/contacts/sync] link error:', linkError);
    throw new ContactError('Failed to link contact', 500);
  }

  return { id, status: created ? 'created' : 'linked' };
}
