import "dotenv/config";
import { createClient } from "@supabase/supabase-js";

let cachedAuthClient = null;

/**
 * Return stateless Supabase Auth client for Bearer JWT verification without altering existing sessions.
 */
export function getSupabaseAuthClient(env = process.env) {
    if (cachedAuthClient) {
        return cachedAuthClient;
    }

    const authUrl = (env.AUTH_SUPABASE_URL || env.SUPABASE_URL || "").trim();
    const authKey = (
        env.AUTH_SUPABASE_PUBLISHABLE_KEY ||
        env.SUPABASE_PUBLISHABLE_KEY ||
        env.SUPABASE_SERVICE_ROLE_KEY ||
        ""
    ).trim();

    if (!authUrl || !authKey) {
        throw new Error("AUTH_SUPABASE_URL and AUTH_SUPABASE_PUBLISHABLE_KEY are required for JWT verification");
    }

    cachedAuthClient = createClient(authUrl, authKey, {
        auth: {
            persistSession: false,
            autoRefreshToken: false,
            detectSessionInUrl: false
        }
    });

    return cachedAuthClient;
}
