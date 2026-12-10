import { createClient, type SupabaseClient } from "@supabase/supabase-js";

// Lazy, shared service-role client for the SSO handoff path.
// Mirrors src/lib/ai/admin-client.ts and src/lib/flows/admin-client.ts
// — the handoff has no `auth.uid()` yet (the browser arrives with only
// an Aerelle token), so it provisions the user and mints a link
// through the service role. Never import this into client components.
let _adminClient: SupabaseClient | null = null;

export function supabaseAdmin(): SupabaseClient {
  if (!_adminClient) {
    _adminClient = createClient(
      process.env.NEXT_PUBLIC_SUPABASE_URL!,
      process.env.SUPABASE_SERVICE_ROLE_KEY!,
      { auth: { autoRefreshToken: false, persistSession: false } },
    );
  }
  return _adminClient;
}
