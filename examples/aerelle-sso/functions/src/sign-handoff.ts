// ============================================================
// Aerelle → Aerelle Connect SSO handoff — token MINTING (Aerelle side).
//
// The mirror image of Connect's src/lib/auth/sso-handoff.ts verifier.
// Pure + no I/O so it unit-tests without Firebase plumbing, and
// dependency-free HS256 via node:crypto (no jsonwebtoken) — the same
// idiom both repos use. Keep this byte-compatible with the verifier:
// the claim shape and the `${b64url(header)}.${b64url(payload)}`
// signing input must match exactly, or every handoff fails.
// ============================================================

import { createHmac, randomUUID } from "node:crypto";

export interface MintInput {
  /** Aerelle auth uid of the studio owner. Becomes `sub`. */
  ownerUid: string;
  /** Owner's (verified) email — Connect finds-or-creates the user by this. */
  email: string;
  /** Display name, optional. */
  name?: string;
  /** The studio the owner is opening the CRM for. */
  studioId: string;
  /** Whether this studio is entitled to Connect (premium plan). */
  premium: boolean;
}

export interface SignOptions {
  /** Shared secret — must equal Connect's AERELLE_SSO_SECRET. */
  secret: string;
  /** `Math.floor(Date.now() / 1000)` at the call site (injected for tests). */
  nowSeconds: number;
  /** Token lifetime. Default 300s (5 min); Connect caps lifetimes at 600s. */
  ttlSeconds?: number;
  /** `iss`. Default "aerelle" (must match Connect's expectedIssuer). */
  issuer?: string;
  /** `aud`. Default "aerelle-connect" (must match Connect's expectedAudience). */
  audience?: string;
  /** Override the jti (defaults to a random uuid). */
  jti?: string;
}

const DEFAULTS = {
  ttlSeconds: 300,
  issuer: "aerelle",
  audience: "aerelle-connect",
} as const;

function b64url(input: Buffer | string): string {
  return Buffer.from(input).toString("base64url");
}

/**
 * Mint a signed handoff token for a studio owner. The caller is
 * responsible for having already (a) authenticated the owner and
 * (b) confirmed ownership + entitlement — this function only encodes
 * and signs what it's given.
 */
export function signHandoffToken(input: MintInput, opts: SignOptions): string {
  const ttl = opts.ttlSeconds ?? DEFAULTS.ttlSeconds;
  const iat = opts.nowSeconds;
  const payload: Record<string, unknown> = {
    sub: input.ownerUid,
    email: input.email,
    studioId: input.studioId,
    premium: input.premium,
    iss: opts.issuer ?? DEFAULTS.issuer,
    aud: opts.audience ?? DEFAULTS.audience,
    iat,
    exp: iat + ttl,
    jti: opts.jti ?? randomUUID(),
  };
  if (input.name && input.name.length > 0) payload.name = input.name;

  const header = { alg: "HS256", typ: "JWT" };
  const h = b64url(JSON.stringify(header));
  const p = b64url(JSON.stringify(payload));
  const sig = createHmac("sha256", opts.secret).update(`${h}.${p}`).digest("base64url");
  return `${h}.${p}.${sig}`;
}

/** Build the full Connect landing URL for a freshly minted token. */
export function handoffUrl(connectBaseUrl: string, token: string): string {
  const base = connectBaseUrl.replace(/\/+$/, "");
  return `${base}/auth/handoff?token=${encodeURIComponent(token)}`;
}
