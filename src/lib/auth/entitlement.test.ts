import { describe, it, expect } from "vitest";

import {
  PLAN_FREE,
  PLAN_PREMIUM,
  normalizePlan,
  isPremiumPlan,
  planFromPremiumClaim,
} from "./entitlement";

describe("entitlement plan helpers", () => {
  it("normalizePlan only accepts the closed vocabulary", () => {
    expect(normalizePlan("premium")).toBe(PLAN_PREMIUM);
    expect(normalizePlan("free")).toBe(PLAN_FREE);
    // Anything unexpected is treated as free — fail closed, never premium.
    expect(normalizePlan("enterprise")).toBe(PLAN_FREE);
    expect(normalizePlan("")).toBe(PLAN_FREE);
    expect(normalizePlan(null)).toBe(PLAN_FREE);
    expect(normalizePlan(undefined)).toBe(PLAN_FREE);
    expect(normalizePlan(true)).toBe(PLAN_FREE);
    expect(normalizePlan({ plan: "premium" })).toBe(PLAN_FREE);
  });

  it("isPremiumPlan is the single source of truth", () => {
    expect(isPremiumPlan(PLAN_PREMIUM)).toBe(true);
    expect(isPremiumPlan(PLAN_FREE)).toBe(false);
  });

  it("planFromPremiumClaim maps the token's boolean to a plan", () => {
    expect(planFromPremiumClaim(true)).toBe(PLAN_PREMIUM);
    expect(planFromPremiumClaim(false)).toBe(PLAN_FREE);
  });

  it("round-trips a premium claim through normalize", () => {
    expect(isPremiumPlan(normalizePlan(planFromPremiumClaim(true)))).toBe(true);
    expect(isPremiumPlan(normalizePlan(planFromPremiumClaim(false)))).toBe(false);
  });
});
