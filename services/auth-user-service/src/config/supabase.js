import { createClient } from "@supabase/supabase-js";
import dotenv from "dotenv";

dotenv.config();

const URL = process.env.SUPABASE_URL;
const SERVICE_ROLE_KEY = process.env.SUPABASE_SERVICE_ROLE_KEY;
const PUBLISHABLE_KEY = process.env.SUPABASE_PUBLISHABLE_KEY;

const statelessAuthOptions = {
    auth: {
        persistSession: false,
        autoRefreshToken: false
    }
};

const supabase = createClient(URL, SERVICE_ROLE_KEY, statelessAuthOptions);
const supabaseAuth = createClient(URL, PUBLISHABLE_KEY, statelessAuthOptions);

export { supabaseAuth };
export default supabase;