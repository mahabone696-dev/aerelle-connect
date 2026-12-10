# Aerelle-side SSO handoff (reference)

This is the **identity-provider half** of the Aerelle → Aerelle Connect SSO
flow. It is a reference bundle — it belongs in the **Aerelle** app's Firebase
project, not in this Next.js repo — and lives here only so both halves of the
handshake are documented together.

The receiving half (`/auth/handoff`) lives in this repo at
`src/app/auth/handoff/route.ts`, backed by `src/lib/auth/sso-handoff.ts`.

## The flow

```
Aerelle web client                 Firebase callable            Aerelle Connect
(studio owner)                     mintConnectToken             /auth/handoff
      │  click "Open CRM"                │                             │
      ├─ httpsCallable({ studioId }) ───▶│                             │
      │                                  │ verify owner + premium      │
      │                                  │ mint HS256 token (5 min)    │
      │◀──────── { url } ────────────────┤                             │
      │  window.location = url ──────────┼────────────────────────────▶│
      │                                  │                             │ verify token
      │                                  │                             │ find/create user
      │                                  │                             │ mint Supabase session
      │◀───────────────────────────── redirect /dashboard ────────────┤
```

The token is a short-lived (default 5 min) HS256 JWT. Both sides share one
secret (`AERELLE_SSO_SECRET`); the signer here and the verifier in Connect are
byte-compatible — same claim shape, same `base64url(header).base64url(payload)`
signing input. Connect caps accepted lifetimes at 600s, pins `iss=aerelle` and
`aud=aerelle-connect`, and rejects `alg:none`.

## Files

- `functions/src/sign-handoff.ts` — pure, dependency-free HS256 signer +
  `handoffUrl()` helper. Mirror of Connect's verifier.
- `functions/src/index.ts` — the `mintConnectToken` callable: owner check,
  premium gate, mint, return URL.
- `functions/src/sign-handoff.test.ts` — unit tests for the signer.

## Wiring it into Aerelle

1. Copy `functions/` into the Aerelle repo root (it has no `functions/` dir yet).

2. Add the functions block to Aerelle's `firebase.json`:

   ```json
   "functions": {
     "source": "functions",
     "runtime": "nodejs20",
     "predeploy": ["npm --prefix functions run build"]
   }
   ```

3. Set the shared secret and the Connect base URL:

   ```sh
   firebase functions:secrets:set AERELLE_SSO_SECRET   # == Connect's AERELLE_SSO_SECRET
   # CONNECT_BASE_URL via functions/.env, e.g. CONNECT_BASE_URL=https://connect.aerelle.app
   ```

4. Install, test, deploy:

   ```sh
   cd functions && npm install && npm test && npm run build
   firebase deploy --only functions:mintConnectToken
   ```

5. Call it from the Aerelle web client:

   ```ts
   import { getFunctions, httpsCallable } from "firebase/functions";

   async function openConnect(studioId: string) {
     const mint = httpsCallable(getFunctions(), "mintConnectToken");
     const { data } = await mint({ studioId });
     window.location.assign((data as { url: string }).url);
   }
   ```

## Entitlement — the settled model

`studios/{sid}.plan ∈ {"free","premium"}` is the **canonical source of truth**,
and it is **server-write-only**: see `firestore.rules.snippet`, which lets an
owner read their plan but never set it to `premium` — only a trusted backend
(a billing/Stripe webhook or an admin Cloud Function via the Admin SDK) may
write it. That closes the self-grant hole.

The flow end to end:

1. `mintConnectToken` reads `studios/{sid}.plan`, refuses non-premium, and
   stamps `premium: true` into the short-lived token.
2. Connect's `/auth/handoff` verifies the token and **caches** the plan in its
   `aerelle_links` table (migration `070`), written only by the service role
   from the signed claims — never by the user.
3. Premium-gated Connect routes call `requirePremium()`
   (`src/lib/auth/entitlement.ts`), which reads that cache and returns HTTP 402
   when the account isn't premium. The session lasts hours, so routes check the
   table rather than the one-time token.
4. Each handoff refreshes the cached plan, so a downgrade propagates on the
   owner's next login.

**Two things still to wire when you productionise billing:**

- Set `studios/{sid}.plan = "premium"` from your real subscription event
  (Stripe webhook → admin write). Until then, set it by hand in the Firebase
  console to test the flow.
- *(Optional, for instant downgrades)* an Aerelle→Connect webhook that updates
  `aerelle_links.plan` out of band, instead of waiting for the next login. The
  `aerelle_user_id` index on that table exists for exactly this lookup.
