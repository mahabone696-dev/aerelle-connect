// ============================================================
// syncStudioContacts — Firebase callable (Aerelle side).
//
// Pushes a studio's members into Aerelle Connect via the scoped REST
// API (POST /api/v1/contacts/sync). A premium studio owner triggers it
// (or a scheduled function calls it); it reads studios/{sid}/members,
// maps each to a contact keyed by the member doc id (external_id), and
// upserts them in batches of 100.
//
// Privacy: member names / phones / emails are forwarded to Connect at
// runtime only. Never log them — log counts, never fields.
//
// Secrets / params:
//   CONNECT_API_KEY   — a Connect API key with the `contacts:write`
//                       scope (mint it in Connect → Settings → API keys).
//                       firebase functions:secrets:set CONNECT_API_KEY
//   CONNECT_BASE_URL  — e.g. https://connect.aerelle.app
// ============================================================

import { onCall, HttpsError } from "firebase-functions/v2/https";
import { defineSecret, defineString } from "firebase-functions/params";
import { getApps, initializeApp } from "firebase-admin/app";
import { getFirestore } from "firebase-admin/firestore";

const CONNECT_API_KEY = defineSecret("CONNECT_API_KEY");
const CONNECT_BASE_URL = defineString("CONNECT_BASE_URL");

const BATCH = 100; // matches Connect's MAX_SYNC_BATCH

if (getApps().length === 0) initializeApp();

interface StudioDoc {
  ownerUids?: string[];
  plan?: string;
  connect?: { plan?: string };
}

interface SyncContact {
  external_id: string;
  phone: string;
  name?: string;
  email?: string;
}

function chunk<T>(arr: T[], size: number): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < arr.length; i += size) out.push(arr.slice(i, i + size));
  return out;
}

export const syncStudioContacts = onCall(
  { secrets: [CONNECT_API_KEY] },
  async (request) => {
    const auth = request.auth;
    if (!auth) throw new HttpsError("unauthenticated", "Sign in to Aerelle first.");

    const studioId = String(request.data?.studioId ?? "").trim();
    if (!studioId) throw new HttpsError("invalid-argument", "studioId is required.");

    const db = getFirestore();
    const studioSnap = await db.doc(`studios/${studioId}`).get();
    if (!studioSnap.exists) throw new HttpsError("not-found", "Studio not found.");
    const studio = (studioSnap.data() ?? {}) as StudioDoc;

    // Owner + premium — same gate as mintConnectToken (plan is the
    // server-write-only source of truth; see firestore.rules.snippet).
    if (!Array.isArray(studio.ownerUids) || !studio.ownerUids.includes(auth.uid)) {
      throw new HttpsError("permission-denied", "Only studio owners can sync.");
    }
    const premium = studio.plan === "premium" || studio.connect?.plan === "premium";
    if (!premium) {
      throw new HttpsError("permission-denied", "Contact sync is a premium feature.");
    }

    // Map members → sync contacts. A member with no phone can't be a
    // WhatsApp contact, so skip it (counted as `skipped`, not an error).
    const membersSnap = await db.collection(`studios/${studioId}/members`).get();
    const contacts: SyncContact[] = [];
    let skipped = 0;
    for (const doc of membersSnap.docs) {
      const m = doc.data() as { phone?: string; name?: string; email?: string };
      const phone = typeof m.phone === "string" ? m.phone.trim() : "";
      if (!phone) {
        skipped++;
        continue;
      }
      const c: SyncContact = { external_id: doc.id, phone };
      if (m.name) c.name = m.name;
      if (m.email) c.email = m.email;
      contacts.push(c);
    }

    const base = CONNECT_BASE_URL.value().replace(/\/+$/, "");
    const key = CONNECT_API_KEY.value();
    const summary = { created: 0, updated: 0, linked: 0, failed: 0 };

    for (const batch of chunk(contacts, BATCH)) {
      const res = await fetch(`${base}/api/v1/contacts/sync`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          authorization: `Bearer ${key}`,
        },
        body: JSON.stringify({ contacts: batch }),
      });
      if (!res.ok) {
        // Don't leak the response body (could echo contact data) into the
        // thrown error — just the status.
        throw new HttpsError(
          "internal",
          `Connect sync failed with HTTP ${res.status}.`,
        );
      }
      const json = (await res.json()) as {
        summary?: Partial<typeof summary>;
      };
      if (json.summary) {
        summary.created += json.summary.created ?? 0;
        summary.updated += json.summary.updated ?? 0;
        summary.linked += json.summary.linked ?? 0;
        summary.failed += json.summary.failed ?? 0;
      }
    }

    return {
      members: membersSnap.size,
      synced: contacts.length,
      skipped,
      summary,
    };
  },
);
