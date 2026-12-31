import { createClient } from "@supabase/supabase-js";

let cached = null;

export function getSupabaseAuthClient(env = process.env) {
    if (cached) return cached;
    const url = env.SUPABASE_URL?.trim();
    const key = (env.SUPABASE_PUBLISHABLE_KEY || env.SUPABASE_ANON_KEY || "").trim();
    if (!url || !key) return null;
    cached = createClient(url, key, {
        auth: { persistSession: false, autoRefreshToken: false }
    });
    return cached;
}
