// ============================================================
// mintConnectToken — Firebase callable (Aerelle side).
//
// A premium studio owner clicks "Open CRM" in Aerelle; the web client
// calls this callable, which:
//   1. trusts request.auth (Firebase verified the ID token already),
//   2. confirms the caller is an owner of the studio,
//   3. confirms the studio is entitled to Connect (premium),
//   4. mints a short-lived HS256 handoff token, and
//   5. returns the Connect landing URL to redirect the browser to.
//
// Deploy:  firebase deploy --only functions:mintConnectToken
// Secret:  firebase functions:secrets:set AERELLE_SSO_SECRET
//          (must equal Connect's AERELLE_SSO_SECRET)
// Param:   CONNECT_BASE_URL  (e.g. https://connect.aerelle.app) — set in
//          functions/.env or via functions config.
//
// Client (Aerelle, firebase/functions):
//   const fn = httpsCallable(getFunctions(), "mintConnectToken");
//   const { data } = await fn({ studioId });
//   window.location.assign((data as { url: string }).url);
// ============================================================

import { onCall, HttpsError } from "firebase-functions/v2/https";
import { defineSecret, defineString } from "firebase-functions/params";
import { getApps, initializeApp } from "firebase-admin/app";
import { getFirestore } from "firebase-admin/firestore";

import { signHandoffToken, handoffUrl } from "./sign-handoff";

const AERELLE_SSO_SECRET = defineSecret("AERELLE_SSO_SECRET");
const CONNECT_BASE_URL = defineString("CONNECT_BASE_URL");

if (getApps().length === 0) initializeApp();

interface StudioDoc {
  ownerUids?: string[];
  // Entitlement source — see TODO below.
  plan?: string;
  connect?: { plan?: string };
}

export const mintConnectToken = onCall(
  { secrets: [AERELLE_SSO_SECRET], enforceAppCheck: false },
  async (request) => {
    const auth = request.auth;
    if (!auth) {
      throw new HttpsError("unauthenticated", "Sign in to Aerelle first.");
    }

    const studioId = String(request.data?.studioId ?? "").trim();
    if (!studioId) {
      throw new HttpsError("invalid-argument", "studioId is required.");
    }

    // Connect finds-or-creates the user by email, so a verified one is required.
    const email = typeof auth.token.email === "string" ? auth.token.email : "";
    if (!email || auth.token.email_verified !== true) {
      throw new HttpsError(
        "failed-precondition",
        "A verified email is required to open Connect.",
      );
    }

    const snap = await getFirestore().doc(`studios/${studioId}`).get();
    if (!snap.exists) {
      throw new HttpsError("not-found", "Studio not found.");
    }
    const studio = (snap.data() ?? {}) as StudioDoc;

    // Only owners get the CRM (mirrors firestore.rules isOwner()).
    if (!Array.isArray(studio.ownerUids) || !studio.ownerUids.includes(auth.uid)) {
      throw new HttpsError(
        "permission-denied",
        "Only studio owners can open Connect.",
      );
    }

    // Entitlement gate. Premium isn't modelled in Aerelle yet, so this
    // reads a `plan` field off the studio doc as a placeholder.
    // TODO(entitlement): settle the canonical source — a `plan` field, a
    // billing/subscription doc, or a custom claim — and update this one
    // read. Connect re-checks the `premium` claim on its side, so a
    // downgrade between mint and landing is still caught there.
    const premium = studio.plan === "premium" || studio.connect?.plan === "premium";
    if (!premium) {
      throw new HttpsError(
        "permission-denied",
        "Aerelle Connect is a premium feature for this studio.",
      );
    }

    const name = typeof auth.token.name === "string" ? auth.token.name : undefined;

    const token = signHandoffToken(
      { ownerUid: auth.uid, email, name, studioId, premium: true },
      {
        secret: AERELLE_SSO_SECRET.value(),
        nowSeconds: Math.floor(Date.now() / 1000),
      },
    );

    return { url: handoffUrl(CONNECT_BASE_URL.value(), token) };
  },
);
