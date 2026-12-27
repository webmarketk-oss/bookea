import { createServerClient } from "@supabase/ssr";
import { cookies } from "next/headers";
import { wrapCenterSettingsClient } from "@/api/seya/guard-center-update";
import { fetchForSupabaseKey } from "@/lib/supabase-fetch";
import { assertIsolatedDevSupabaseUrl } from "@/lib/supabase-isolation";

export async function createClient() {
  const cookieStore = await cookies();
  const key = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!;
  assertIsolatedDevSupabaseUrl(process.env.NEXT_PUBLIC_SUPABASE_URL);

  const client = createServerClient(
    process.env.NEXT_PUBLIC_SUPABASE_URL!,
    key,
    {
      global: { fetch: fetchForSupabaseKey(key) },
      cookies: {
        getAll() {
          return cookieStore.getAll();
        },
        setAll(cookiesToSet) {
          try {
            cookiesToSet.forEach(({ name, value, options }) =>
              cookieStore.set(name, value, options)
            );
          } catch {
            // Ignoré dans les Server Components en lecture seule
          }
        },
      },
    }
  );
  return wrapCenterSettingsClient(client) as typeof client;
}
