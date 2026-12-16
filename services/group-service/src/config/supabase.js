import "dotenv/config";

import { createClient } from "@supabase/supabase-js";

const supabaseUrl = process.env.SUPABASE_URL;

const supabaseKey = process.env.SUPABASE_SECRET_KEY;

const supabaseSchema = process.env.SUPABASE_SCHEMA;

if (!supabaseUrl || !supabaseKey || !supabaseSchema) {
    throw new Error("Supabase configuration is missing");
}

const supabase = createClient(
    supabaseUrl,
    supabaseKey,
    {
        db: {
            schema: supabaseSchema
        },
        auth: {
            persistSession: false,
            autoRefreshToken: false
        }
    }
);

export default supabase;
