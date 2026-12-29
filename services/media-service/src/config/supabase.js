import "dotenv/config";
import { createClient } from "@supabase/supabase-js";

const supabaseUrl = process.env.SUPABASE_URL;
const supabaseSecretKey = process.env.SUPABASE_SECRET_KEY;

if (!supabaseUrl || !supabaseSecretKey) {
    throw new Error("Supabase credentials are missing");
}

const statelessAuthOptions = {
    persistSession: false,
    autoRefreshToken: false,
    detectSessionInUrl: false
};

const supabase = createClient(
    supabaseUrl,
    supabaseSecretKey,
    {
        auth: statelessAuthOptions
    }
);

const authUrl = process.env.AUTH_SUPABASE_URL || supabaseUrl;
const authKey = process.env.AUTH_SUPABASE_PUBLISHABLE_KEY || supabaseSecretKey;

export const supabaseAuth = createClient(
    authUrl,
    authKey,
    {
        auth: statelessAuthOptions
    }
);

export default supabase;