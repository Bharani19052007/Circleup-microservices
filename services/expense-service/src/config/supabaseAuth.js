import { createClient } from "@supabase/supabase-js";

let cachedClient = null;

export function getSupabaseAuthClient(env = process.env) {
    if (cachedClient) return cachedClient;
    const url = env.SUPABASE_URL?.trim();
    const key = env.SUPABASE_PUBLISHABLE_KEY?.trim();
    if (!url || !key) return null;
    cachedClient = createClient(url, key, {
        auth: {
            persistSession: false,
            autoRefreshToken: false
        }
    });
    return cachedClient;
}
