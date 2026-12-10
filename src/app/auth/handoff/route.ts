// ============================================================
// GET /auth/handoff?token=…
//
// SSO landing route for the Aerelle → Aerelle Connect handoff.
// Aerelle (identity provider) redirects a premium studio owner's
// browser here with a short-lived HS256 token. We verify it, find or
// create the matching Connect user, mint a Supabase session (cookies),
// and land them in the CRM. On any failure we redirect to /login with
// a generic reason — we never leak which check tripped.
//
// Runtime: nodejs (needs node:crypto for verification and the
// service-role key, neither of which belongs on the edge).
// ============================================================

import { NextResponse } from "next/server";

import { createClient } from "@/lib/supabase/server";
import { supabaseAdmin } from "@/lib/auth/admin-client";
import { verifyHandoffToken } from "@/lib/auth/sso-handoff";
import { DEFAULT_NEXT_PATH, LOGIN_PATH } from "@/lib/auth/callback";
import { resolveProfileAccountId } from "@/lib/auth/session-user";
import { planFromPremiumClaim, upsertAerelleLink } from "@/lib/auth/entitlement";

export const runtime = "nodejs";
// Never cache an auth exchange.
export const dynamic = "force-dynamic";

function redirect(request: Request, path: string): NextResponse {
  return NextResponse.redirect(new URL(path, request.url));
}

export async function GET(request: Request): Promise<NextResponse> {
  const url = new URL(request.url);
  const token = url.searchParams.get("token");
  const secret = process.env.AERELLE_SSO_SECRET;

  if (!token || !secret) {
    return redirect(request, `${LOGIN_PATH}?error=link_invalid`);
  }

  const result = verifyHandoffToken(token, {
    secret,
    nowSeconds: Math.floor(Date.now() / 1000),
  });

  if (!result.ok) {
    const reason = result.reason === "expired" ? "link_expired" : "link_invalid";
    return redirect(request, `${LOGIN_PATH}?error=${reason}`);
  }

  const { claims } = result;

  // Premium entitlement gate (layer two — Aerelle also hides the entry
  // point for non-premium studios). A valid token without premium means
  // the studio downgraded since the link was minted.
  if (!claims.premium) {
    return redirect(request, `${LOGIN_PATH}?error=not_entitled`);
  }

  const admin = supabaseAdmin();
  const email = claims.email.toLowerCase().trim();

  // ---- Find or create the Connect user -------------------------------
  // Creating an auth user fires the `handle_new_user` trigger, which
  // bootstraps the account + owner profile (see migration 017). The
  // Aerelle linkage + entitlement are persisted below in `aerelle_links`
  // (migration 070), not in user_metadata.
  const createRes = await admin.auth.admin.createUser({
    email,
    email_confirm: true,
    user_metadata: { full_name: claims.name ?? "" },
  });

  if (createRes.error) {
    // Already-registered is the expected steady-state path, not an error.
    const alreadyExists =
      createRes.error.status === 422 ||
      /already.*(registered|exists)/i.test(createRes.error.message);
    if (!alreadyExists) {
      console.error("[auth/handoff] createUser failed:", createRes.error);
      return redirect(request, `${LOGIN_PATH}?error=link_invalid`);
    }
  }

  // ---- Mint a session for that email --------------------------------
  // generateLink gives us a one-time `hashed_token` we immediately
  // exchange server-side with verifyOtp, which sets the SSR session
  // cookies on the response. No email is ever sent.
  const linkRes = await admin.auth.admin.generateLink({
    type: "magiclink",
    email,
  });

  const hashedToken = linkRes.data?.properties?.hashed_token;
  if (linkRes.error || !hashedToken) {
    console.error("[auth/handoff] generateLink failed:", linkRes.error);
    return redirect(request, `${LOGIN_PATH}?error=link_invalid`);
  }

  const supabase = await createClient();
  const verifyRes = await supabase.auth.verifyOtp({
    type: "magiclink",
    token_hash: hashedToken,
  });

  if (verifyRes.error) {
    console.error("[auth/handoff] verifyOtp failed:", verifyRes.error);
    return redirect(request, `${LOGIN_PATH}?error=link_invalid`);
  }

  // ---- Persist the link + entitlement -------------------------------
  // Cache the studio's plan in `aerelle_links` so premium-gated routes
  // can check it for the life of this session (see entitlement.ts). The
  // row is service-role-written, from the Aerelle-signed claims — never
  // by the user. A failed refresh doesn't block login: the session is
  // valid, and premium routes simply read the user as free until the
  // next handoff retries the upsert.
  const linkedUserId = verifyRes.data.user?.id;
  if (linkedUserId) {
    const accountId = await resolveProfileAccountId(supabase, linkedUserId);
    if (accountId) {
      const err = await upsertAerelleLink(admin, {
        userId: linkedUserId,
        accountId,
        aerelleUserId: claims.sub,
        studioId: claims.studioId ?? null,
        plan: planFromPremiumClaim(claims.premium),
      });
      if (err) console.error("[auth/handoff] entitlement upsert failed:", err);
    } else {
      console.error("[auth/handoff] no account_id for user", linkedUserId);
    }
  }

  // Session cookies are now set by the SSR client. Land in the CRM.
  return redirect(request, DEFAULT_NEXT_PATH);
}
