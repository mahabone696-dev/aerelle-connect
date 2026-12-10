import { describe, it, expect } from "vitest";
import { createHmac } from "node:crypto";

import { signHandoffToken, handoffUrl } from "./sign-handoff";

const SECRET = "shared-secret";
const NOW = 1_700_000_000;

describe("signHandoffToken", () => {
  it("emits a 3-part HS256 JWT with expected claims + a valid signature", () => {
    const token = signHandoffToken(
      { ownerUid: "u1", email: "e@x.y", name: "N", studioId: "sid", premium: true },
      { secret: SECRET, nowSeconds: NOW },
    );
    const [h, p, s] = token.split(".");
    expect(JSON.parse(Buffer.from(h, "base64url").toString())).toEqual({
      alg: "HS256",
      typ: "JWT",
    });
    const payload = JSON.parse(Buffer.from(p, "base64url").toString());
    expect(payload.sub).toBe("u1");
    expect(payload.premium).toBe(true);
    expect(payload.iss).toBe("aerelle");
    expect(payload.aud).toBe("aerelle-connect");
    expect(payload.name).toBe("N");
    expect(payload.exp - payload.iat).toBe(300); // default TTL
    expect(typeof payload.jti).toBe("string");
    const expectedSig = createHmac("sha256", SECRET).update(`${h}.${p}`).digest("base64url");
    expect(s).toBe(expectedSig);
  });

  it("omits name when absent and honours a custom ttl", () => {
    const token = signHandoffToken(
      { ownerUid: "u", email: "e@x.y", studioId: "s", premium: false },
      { secret: SECRET, nowSeconds: NOW, ttlSeconds: 120 },
    );
    const payload = JSON.parse(Buffer.from(token.split(".")[1], "base64url").toString());
    expect("name" in payload).toBe(false);
    expect(payload.premium).toBe(false);
    expect(payload.exp - payload.iat).toBe(120);
  });

  it("handoffUrl trims trailing slashes and encodes the token", () => {
    expect(handoffUrl("https://connect.aerelle.app///", "TOK.EN")).toBe(
      "https://connect.aerelle.app/auth/handoff?token=TOK.EN",
    );
  });
});
