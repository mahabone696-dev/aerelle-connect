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
  // bootstraps the account + owner profile (see migration 017). We stash
  // the Aerelle linkage in user_metadata so later syncs can match.
  //
  // TODO(entitlement): persist (aerelle_user_id, studio_id, plan) in a
  // dedicated `aerelle_links` table via a new migration, and refresh the
  // premium flag on each handoff, rather than trusting user_metadata.
  const createRes = await admin.auth.admin.createUser({
    email,
    email_confirm: true,
    user_metadata: {
      full_name: claims.name ?? "",
      aerelle_user_id: claims.sub,
      aerelle_studio_id: claims.studioId ?? null,
    },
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

  // Session cookies are now set by the SSR client. Land in the CRM.
  return redirect(request, DEFAULT_NEXT_PATH);
}
