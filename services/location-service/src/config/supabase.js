import 'dotenv/config'
import { createClient } from '@supabase/supabase-js'

const supabaseUrl = process.env.SUPABASE_URL
const supabaseKey = process.env.SUPABASE_KEY

if (!supabaseUrl || !supabaseKey) {
    throw new Error('Supabase credentials are missing')
}

const supabase = createClient(
    supabaseUrl,
    supabaseKey,
    {
        db: {
            schema: 'location_service'
        }
    }
)

export default supabase