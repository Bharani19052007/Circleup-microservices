import supabase from '../config/supabase.js'

export const startLiveLocation = async (
    userId,
    groupId,
    latitude,
    longitude,
    duration
) => {
    const startedAt = new Date()

    const expiresAt = new Date(
        startedAt.getTime() + duration * 60 * 1000
    )

    const { data, error } = await supabase
        .from('live_locations')
        .upsert({
            user_id: userId,
            group_id: groupId,
            latitude: latitude,
            longitude: longitude,
            is_active: true,
            started_at: startedAt.toISOString(),
            expires_at: expiresAt.toISOString(),
            updated_at: startedAt.toISOString()
        }, {
            onConflict: 'user_id,group_id'
        })
        .select()
        .single()

    if (error) {
        throw error
    }

    return data
}