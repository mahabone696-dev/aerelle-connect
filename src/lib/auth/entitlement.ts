// ============================================================
// Aerelle Connect entitlement — the premium gate.
//
// The SSO handoff proves a studio's plan once, at login, from a token
// Aerelle signs (src/lib/auth/sso-handoff.ts). This module persists
// that fact in `aerelle_links` (migration 070) and reads it back to
// gate premium features for the life of the session.
//
// Split like the rest of auth/: pure helpers (normalizePlan,
// isPremiumPlan) are unit-tested; the two DB helpers and the route
// guard do I/O and aren't (mirrors account.ts / session-user.ts).
// ============================================================

import { NextResponse } from "next/server";
import type { SupabaseClient } from "@supabase/supabase-js";

export const PLAN_FREE = "free" as const;
export const PLAN_PREMIUM = "premium" as const;
export type Plan = typeof PLAN_FREE | typeof PLAN_PREMIUM;

/** Coerce any stored/claimed value into a known plan (defaults to free). */
export function normalizePlan(value: unknown): Plan {
  return value === PLAN_PREMIUM ? PLAN_PREMIUM : PLAN_FREE;
}

/** The single definition of "is this plan premium". */
export function isPremiumPlan(plan: Plan): boolean {
  return plan === PLAN_PREMIUM;
}

/** Map the handoff token's boolean `premium` claim to a stored plan. */
export function planFromPremiumClaim(premium: boolean): Plan {
  return premium ? PLAN_PREMIUM : PLAN_FREE;
}

export interface Entitlement {
  plan: Plan;
  premium: boolean;
  studioId: string | null;
  aerelleUserId: string | null;
}

/** A free/unlinked default, for callers that prefer a value to a null. */
export const NO_ENTITLEMENT: Entitlement = {
  plan: PLAN_FREE,
  premium: false,
  studioId: null,
  aerelleUserId: null,
};

export interface AerelleLinkInput {
  /** Connect (Supabase) user id. */
  userId: string;
  /** Connect account id (from the caller's profile). */
  accountId: string;
  /** Aerelle's uid for this owner (token `sub`). */
  aerelleUserId: string;
  /** Aerelle studio id (token `studioId`), if present. */
  studioId: string | null;
  /** Plan to cache. */
  plan: Plan;
}

/**
 * Upsert the entitlement row. MUST be called with a service-role client
 * — `aerelle_links` has no write policy for `authenticated`, so an
 * RLS-scoped client would be silently rejected. Returns the error (or
 * null); callers decide whether a failed refresh should block login.
 */
export async function upsertAerelleLink(
  admin: SupabaseClient,
  input: AerelleLinkInput,
): Promise<Error | null> {
  const { error } = await admin.from("aerelle_links").upsert(
    {
      user_id: input.userId,
      account_id: input.accountId,
      aerelle_user_id: input.aerelleUserId,
      studio_id: input.studioId,
      plan: input.plan,
      updated_at: new Date().toISOString(),
    },
    { onConflict: "user_id" },
  );
  return error ? new Error(error.message) : null;
}

/**
 * Read the caller's own entitlement (RLS-scoped client). An unlinked
 * user (no row) reads as free, never an error.
 */
export async function getEntitlement(
  supabase: SupabaseClient,
  userId: string,
): Promise<Entitlement> {
  const { data, error } = await supabase
    .from("aerelle_links")
    .select("plan, studio_id, aerelle_user_id")
    .eq("user_id", userId)
    .maybeSingle();

  if (error || !data) return NO_ENTITLEMENT;

  const plan = normalizePlan(data.plan);
  return {
    plan,
    premium: isPremiumPlan(plan),
    studioId: (data.studio_id as string | null) ?? null,
    aerelleUserId: (data.aerelle_user_id as string | null) ?? null,
  };
}

/**
 * Route guard for premium-only API endpoints. Mirrors the shape of
 * getSessionUser() so a route can do:
 *
 *   const gate = await requirePremium(ctx.supabase, ctx.userId);
 *   if (!gate.ok) return gate.response;
 *   // ...premium work, gate.entitlement available
 *
 * Returns HTTP 402 Payment Required when the account isn't premium.
 */
export async function requirePremium(
  supabase: SupabaseClient,
  userId: string,
): Promise<
  | { ok: true; entitlement: Entitlement }
  | { ok: false; response: NextResponse }
> {
  const entitlement = await getEntitlement(supabase, userId);
  if (!entitlement.premium) {
    return {
      ok: false,
      response: NextResponse.json(
        {
          error: "This feature requires an Aerelle premium plan.",
          code: "premium_required",
        },
        { status: 402 },
      ),
    };
  }
  return { ok: true, entitlement };
}
