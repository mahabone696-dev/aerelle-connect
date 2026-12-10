// ============================================================
// Aerelle → Aerelle Connect SSO handoff — token verification.
//
// Aerelle (the booking app) is the identity provider. When a studio
// owner on the premium plan clicks "Open CRM", Aerelle mints a
// short-lived HS256 JWT signed with a secret shared with Connect
// (AERELLE_SSO_SECRET) and redirects the browser to
// `/auth/handoff?token=…`. This module verifies that token.
//
// Pure + no I/O, so it unit-tests without Next request plumbing
// (mirrors src/lib/auth/callback.ts). It deliberately re-implements
// HS256 with `node:crypto` rather than adding a JWT dependency — the
// same choice src/lib/webhooks/sign.ts makes for HMAC signatures.
//
// Security model
// --------------
//   - HS256 only. An `alg` of `none` (or anything else) is rejected
//     before any signature work — the classic JWT algorithm-confusion
//     footgun.
//   - Constant-time signature compare (timingSafeEqual).
//   - `exp` is required and enforced; `iat`/`nbf` enforced when present.
//   - A hard TTL cap (maxTtlSeconds) rejects a token whose lifetime is
//     longer than a handoff should ever need, even if `exp` says so —
//     a leaked long-lived token is the thing we most want to avoid.
//   - `iss` and `aud` are pinned so a token minted for some other
//     relying party can't be replayed here.
//   - The clock is injected (nowSeconds) — callers control time, tests
//     stay deterministic.
// ============================================================

import { createHmac, timingSafeEqual } from "node:crypto";

/** Claims Aerelle puts in the handoff token. */
export interface HandoffClaims {
  /** Aerelle's stable user id for the studio owner (becomes external link id). */
  sub: string;
  /** Owner's email — the key we find-or-create the Connect user by. */
  email: string;
  /** Display name, optional. */
  name?: string;
  /** Aerelle studio id this owner is acting for, optional but recommended. */
  studioId?: string;
  /** Premium entitlement to Connect. Handoff is refused when not true. */
  premium: boolean;
  iss: string;
  aud: string;
  iat: number;
  nbf?: number;
  exp: number;
  /** Unique token id, for optional replay tracking by the caller. */
  jti?: string;
}

export type HandoffFailure =
  | "malformed"
  | "bad_alg"
  | "bad_signature"
  | "expired"
  | "not_yet_valid"
  | "ttl_too_long"
  | "wrong_issuer"
  | "wrong_audience"
  | "missing_claims";

export interface VerifyOptions {
  /** Shared secret (AERELLE_SSO_SECRET). */
  secret: string;
  /** `Math.floor(Date.now() / 1000)` at the call site. */
  nowSeconds: number;
  /** Required `iss`. Default "aerelle". */
  expectedIssuer?: string;
  /** Required `aud`. Default "aerelle-connect". */
  expectedAudience?: string;
  /** Reject tokens whose (exp - iat) exceeds this. Default 600s (10 min). */
  maxTtlSeconds?: number;
  /** Allowance for clock skew on exp/nbf/iat. Default 60s. */
  clockToleranceSeconds?: number;
}

export type VerifyResult =
  | { ok: true; claims: HandoffClaims }
  | { ok: false; reason: HandoffFailure };

const DEFAULTS = {
  expectedIssuer: "aerelle",
  expectedAudience: "aerelle-connect",
  maxTtlSeconds: 600,
  clockToleranceSeconds: 60,
} as const;

function fail(reason: HandoffFailure): VerifyResult {
  return { ok: false, reason };
}

/** base64url → Buffer. Returns null on anything that isn't valid base64url. */
function decodeSegment(seg: string): Buffer | null {
  if (typeof seg !== "string" || seg.length === 0) return null;
  // base64url alphabet only; no padding expected.
  if (!/^[A-Za-z0-9_-]+$/.test(seg)) return null;
  try {
    return Buffer.from(seg, "base64url");
  } catch {
    return null;
  }
}

function base64urlJson(seg: string): Record<string, unknown> | null {
  const buf = decodeSegment(seg);
  if (!buf) return null;
  try {
    const parsed = JSON.parse(buf.toString("utf8"));
    if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) {
      return null;
    }
    return parsed as Record<string, unknown>;
  } catch {
    return null;
  }
}

function isNonEmptyString(v: unknown): v is string {
  return typeof v === "string" && v.length > 0;
}

/**
 * Verify an Aerelle handoff JWT and return its validated claims.
 *
 * Every rejection collapses to a `HandoffFailure` reason — the route
 * maps all of them to the same generic "link invalid" redirect so a
 * probing client learns nothing about which check tripped.
 */
export function verifyHandoffToken(
  token: string,
  opts: VerifyOptions,
): VerifyResult {
  const expectedIssuer = opts.expectedIssuer ?? DEFAULTS.expectedIssuer;
  const expectedAudience = opts.expectedAudience ?? DEFAULTS.expectedAudience;
  const maxTtl = opts.maxTtlSeconds ?? DEFAULTS.maxTtlSeconds;
  const skew = opts.clockToleranceSeconds ?? DEFAULTS.clockToleranceSeconds;

  if (!isNonEmptyString(token) || !isNonEmptyString(opts.secret)) {
    return fail("malformed");
  }

  const parts = token.split(".");
  if (parts.length !== 3) return fail("malformed");
  const [headerSeg, payloadSeg, signatureSeg] = parts;

  const header = base64urlJson(headerSeg);
  if (!header) return fail("malformed");
  // HS256 only — reject `none` and any asymmetric/other alg up front.
  if (header.alg !== "HS256") return fail("bad_alg");
  if (header.typ !== undefined && header.typ !== "JWT") return fail("bad_alg");

  // Constant-time signature check over the exact signing input.
  const signingInput = `${headerSeg}.${payloadSeg}`;
  const expectedSig = createHmac("sha256", opts.secret)
    .update(signingInput)
    .digest();
  const presentedSig = decodeSegment(signatureSeg);
  if (!presentedSig) return fail("bad_signature");
  if (presentedSig.length !== expectedSig.length) return fail("bad_signature");
  if (!timingSafeEqual(presentedSig, expectedSig)) return fail("bad_signature");

  const payload = base64urlJson(payloadSeg);
  if (!payload) return fail("malformed");

  // Required claim shapes.
  if (
    !isNonEmptyString(payload.sub) ||
    !isNonEmptyString(payload.email) ||
    !isNonEmptyString(payload.iss) ||
    !isNonEmptyString(payload.aud) ||
    typeof payload.iat !== "number" ||
    typeof payload.exp !== "number" ||
    typeof payload.premium !== "boolean"
  ) {
    return fail("missing_claims");
  }

  if (payload.iss !== expectedIssuer) return fail("wrong_issuer");
  if (payload.aud !== expectedAudience) return fail("wrong_audience");

  // Temporal checks (with skew). `iat` in the far future is suspect.
  if (payload.iat - skew > opts.nowSeconds) return fail("not_yet_valid");
  if (typeof payload.nbf === "number" && payload.nbf - skew > opts.nowSeconds) {
    return fail("not_yet_valid");
  }
  if (payload.exp + skew <= opts.nowSeconds) return fail("expired");
  if (payload.exp - payload.iat > maxTtl) return fail("ttl_too_long");

  const claims: HandoffClaims = {
    sub: payload.sub,
    email: payload.email,
    premium: payload.premium,
    iss: payload.iss,
    aud: payload.aud,
    iat: payload.iat,
    exp: payload.exp,
  };
  if (isNonEmptyString(payload.name)) claims.name = payload.name;
  if (isNonEmptyString(payload.studioId)) claims.studioId = payload.studioId;
  if (typeof payload.nbf === "number") claims.nbf = payload.nbf;
  if (isNonEmptyString(payload.jti)) claims.jti = payload.jti;

  return { ok: true, claims };
}
