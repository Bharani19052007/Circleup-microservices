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
            latitude,
            longitude,
            is_active: true,
            started_at: startedAt.toISOString(),
            expires_at: expiresAt.toISOString(),
            updated_at: startedAt.toISOString()
        }, {
            onConflict: 'user_id,group_id'
        })
        .select()
        .single()

    if (error) throw error

    return data
}

export const updateLiveLocation = async (
    userId,
    groupId,
    latitude,
    longitude
) => {
    const now = new Date().toISOString()

    const { data, error } = await supabase
        .from('live_locations')
        .update({
            latitude,
            longitude,
            updated_at: now
        })
        .eq('user_id', userId)
        .eq('group_id', groupId)
        .eq('is_active', true)
        .gt('expires_at', now)
        .select()
        .maybeSingle()

    if (error) {
        throw error
    }

    return data
}

export const stopLiveLocation = async (userId, groupId) => {
    const now = new Date().toISOString()

    const { data, error } = await supabase
        .from('live_locations')
        .update({
            is_active: false,
            updated_at: now
        })
        .eq('user_id', userId)
        .eq('group_id', groupId)
        .eq('is_active', true)
        .gt('expires_at', now)
        .select()
        .maybeSingle()

    if (error) {
        throw error
    }

    return data
}

export const getGroupLiveLocations = async (groupId) => {
    const now = new Date().toISOString()

    const { data, error } = await supabase
        .from('live_locations')
        .select('user_id, latitude, longitude, updated_at, expires_at')
        .eq('group_id', groupId)
        .eq('is_active', true)
        .gt('expires_at', now)

    if (error) {
        throw error
    }

    return data
}