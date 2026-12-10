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

## Entitlement — the one thing to settle

`premium` is not modelled in Aerelle yet. Both `index.ts` and Connect's route
carry a `TODO(entitlement)`: pick the canonical source (a `plan` field on the
studio doc, a billing/subscription document, or a Firebase custom claim), then
update the single read in each place. The callable currently reads
`studios/{sid}.plan === "premium"` (or `connect.plan`) as a placeholder.
