// ============================================================
// POST /api/v1/contacts/sync — bulk upsert contacts by external id
// (scope: contacts:write)
//
// The endpoint Aerelle calls to push a studio's members into Connect.
// Body: { contacts: [{ external_id, phone, name?, email?, company? }] },
// 1..MAX_SYNC_BATCH items. Each is upserted by external_id (idempotent
// across re-syncs and phone changes).
//
// A malformed payload fails the whole batch (400). A per-row upsert
// failure does NOT fail the batch: the response is 200 with a result
// per item, each either { external_id, id, status } or
// { external_id, error }, so one bad row never blocks the rest.
// ============================================================

import { requireApiKey } from '@/lib/auth/api-context';
import { ok, fail, toApiErrorResponse } from '@/lib/api/v1/respond';
import { resolveAuditUserId, ContactError } from '@/lib/api/v1/contacts';
import {
  parseSyncBody,
  upsertSyncedContact,
  type SyncRowResult,
} from '@/lib/api/v1/contact-sync';

export async function POST(request: Request) {
  try {
    const ctx = await requireApiKey(request, 'contacts:write');

    const body = await request.json().catch(() => null);
    const parsed = parseSyncBody(body);
    if (!parsed.ok) {
      return fail('bad_request', parsed.error, 400);
    }

    const auditUserId = await resolveAuditUserId(ctx.supabase, ctx.accountId);

    const results: SyncRowResult[] = [];
    let created = 0;
    let updated = 0;
    let linked = 0;
    let failed = 0;

    for (const item of parsed.items) {
      try {
        const { id, status } = await upsertSyncedContact(
          ctx.supabase,
          ctx.accountId,
          auditUserId,
          item,
        );
        results.push({ external_id: item.externalId, id, status });
        if (status === 'created') created++;
        else if (status === 'updated') updated++;
        else linked++;
      } catch (err) {
        // Per-row failure: record it and keep going. Only a 400-class
        // ContactError (e.g. a bad phone) carries a caller-safe message;
        // anything else collapses to a generic one.
        const message =
          err instanceof ContactError && err.status === 400
            ? err.message
            : 'Failed to sync contact';
        if (!(err instanceof ContactError)) {
          console.error('[api/v1/contacts/sync] row error:', err);
        }
        results.push({ external_id: item.externalId, error: message });
        failed++;
      }
    }

    return ok({
      count: results.length,
      summary: { created, updated, linked, failed },
      results,
    });
  } catch (err) {
    return toApiErrorResponse(err);
  }
}
