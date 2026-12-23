import 'dotenv/config'
import { createClient } from '@supabase/supabase-js'

const supabase = createClient(
    process.env.SUPABASE_URL,
    process.env.REALTIME_TEST_PUBLIC_KEY,
    {
        auth: {
            persistSession: false,
            autoRefreshToken: false
        }
    }
)

await supabase.realtime.setAuth(
    process.env.REALTIME_TEST_JWT
)

supabase
    .channel('location-test')
    .on('postgres_changes', {
        event: 'UPDATE',
        schema: 'location_service',
        table: 'live_locations',
        filter: `group_id=eq.${process.env.REALTIME_TEST_GROUP_ID}`
    }, () => {
        console.log('Live location update received')
    })
    .subscribe(status => {
        console.log('Subscription status:', status)
    })