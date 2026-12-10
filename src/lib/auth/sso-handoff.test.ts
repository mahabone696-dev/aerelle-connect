import { describe, it, expect } from "vitest";
import { createHmac } from "node:crypto";

import { verifyHandoffToken, type HandoffClaims } from "./sso-handoff";

const SECRET = "test-shared-secret-aerelle-connect";
const NOW = 1_700_000_000; // fixed clock

function b64url(input: Buffer | string): string {
  return Buffer.from(input).toString("base64url");
}

/** Minimal HS256 signer so tests don't depend on a JWT library. */
function sign(
  payload: Record<string, unknown>,
  opts: { secret?: string; alg?: string } = {},
): string {
  const header = { alg: opts.alg ?? "HS256", typ: "JWT" };
  const h = b64url(JSON.stringify(header));
  const p = b64url(JSON.stringify(payload));
  const sig = createHmac("sha256", opts.secret ?? SECRET)
    .update(`${h}.${p}`)
    .digest("base64url");
  return `${h}.${p}.${sig}`;
}

function validPayload(over: Partial<HandoffClaims> = {}): Record<string, unknown> {
  return {
    sub: "aerelle-user-123",
    email: "owner@studio.example",
    name: "Studio Owner",
    studioId: "studio-42",
    premium: true,
    iss: "aerelle",
    aud: "aerelle-connect",
    iat: NOW - 10,
    exp: NOW + 120,
    jti: "tok-abc",
    ...over,
  };
}

const verify = (token: string, over = {}) =>
  verifyHandoffToken(token, { secret: SECRET, nowSeconds: NOW, ...over });

describe("verifyHandoffToken", () => {
  it("accepts a well-formed, in-window, premium token", () => {
    const res = verify(sign(validPayload()));
    expect(res.ok).toBe(true);
    if (res.ok) {
      expect(res.claims.email).toBe("owner@studio.example");
      expect(res.claims.sub).toBe("aerelle-user-123");
      expect(res.claims.studioId).toBe("studio-42");
      expect(res.claims.premium).toBe(true);
    }
  });

  it("rejects a tampered payload (signature mismatch)", () => {
    const token = sign(validPayload());
    const [h, p, s] = token.split(".");
    const forged = { ...validPayload(), premium: true, email: "attacker@evil.example" };
    const tampered = `${h}.${b64url(JSON.stringify(forged))}.${s}`;
    const res = verify(tampered);
    expect(res).toEqual({ ok: false, reason: "bad_signature" });
  });

  it("rejects a token signed with the wrong secret", () => {
    const res = verify(sign(validPayload(), { secret: "not-the-secret" }));
    expect(res).toEqual({ ok: false, reason: "bad_signature" });
  });

  it("rejects alg=none (algorithm confusion)", () => {
    const res = verify(sign(validPayload(), { alg: "none" }));
    expect(res).toEqual({ ok: false, reason: "bad_alg" });
  });

  it("rejects an expired token", () => {
    const res = verify(sign(validPayload({ iat: NOW - 1000, exp: NOW - 500 })));
    expect(res).toEqual({ ok: false, reason: "expired" });
  });

  it("rejects a not-yet-valid (future iat) token", () => {
    const res = verify(sign(validPayload({ iat: NOW + 500, exp: NOW + 800 })));
    expect(res).toEqual({ ok: false, reason: "not_yet_valid" });
  });

  it("rejects a token whose lifetime exceeds the TTL cap", () => {
    const res = verify(sign(validPayload({ iat: NOW, exp: NOW + 4000 })));
    expect(res).toEqual({ ok: false, reason: "ttl_too_long" });
  });

  it("rejects the wrong issuer and wrong audience", () => {
    expect(verify(sign(validPayload({ iss: "someone-else" })))).toEqual({
      ok: false,
      reason: "wrong_issuer",
    });
    expect(verify(sign(validPayload({ aud: "other-app" })))).toEqual({
      ok: false,
      reason: "wrong_audience",
    });
  });

  it("rejects missing required claims", () => {
    const p = validPayload();
    delete (p as Record<string, unknown>).email;
    expect(verify(sign(p))).toEqual({ ok: false, reason: "missing_claims" });
  });

  it("treats a non-boolean premium claim as malformed input", () => {
    const res = verify(sign(validPayload({ premium: "yes" as unknown as boolean })));
    expect(res).toEqual({ ok: false, reason: "missing_claims" });
  });

  it("rejects structurally malformed tokens", () => {
    expect(verify("not-a-jwt")).toEqual({ ok: false, reason: "malformed" });
    expect(verify("a.b")).toEqual({ ok: false, reason: "malformed" });
    expect(verify("")).toEqual({ ok: false, reason: "malformed" });
  });

  it("honours clock tolerance at the expiry boundary", () => {
    // exp is 30s in the past but within the default 60s skew → still ok.
    const res = verify(sign(validPayload({ iat: NOW - 100, exp: NOW - 30 })));
    expect(res.ok).toBe(true);
  });
});
