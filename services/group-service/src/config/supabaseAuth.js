import "dotenv/config";

import { createClient } from "@supabase/supabase-js";

// 1. Common authentication configuration
const authUrl = process.env.AUTH_SUPABASE_URL;

const authKey = process.env.AUTH_SUPABASE_PUBLISHABLE_KEY;

// 2. Validate configuration
if (!authUrl || !authKey) {
    throw new Error(
        "Supabase Auth configuration is missing"
    );
}

// 3. Create stateless authentication client
const supabaseAuth = createClient(
    authUrl,
    authKey,
    {
        auth: {
            persistSession: false,
            autoRefreshToken: false,
            detectSessionInUrl: false
        }
    }
);

// 4. Export authentication client
export default supabaseAuth;