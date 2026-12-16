import { createBrowserClient } from "@supabase/ssr";
import { fetchForSupabaseKey } from "@/lib/supabase-fetch";

const PLACEHOLDER_URL = "https://placeholder.invalid";
const PLACEHOLDER_KEY = "missing-anon-key";

export function createClient() {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL || PLACEHOLDER_URL;
  const key = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY || PLACEHOLDER_KEY;
  return createBrowserClient(url, key, {
    global: { fetch: fetchForSupabaseKey(key) },
  });
}
