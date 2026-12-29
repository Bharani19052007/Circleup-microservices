import supabase from '../config/supabase.js'

const LIVE_LOCATION_SELECT = 'user_id, group_id, latitude, longitude, is_active, started_at, updated_at, expires_at'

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
        .select(LIVE_LOCATION_SELECT)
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
        .select(LIVE_LOCATION_SELECT)
        .maybeSingle()

    if (error) {
        throw error
    }

    return data
}

export const stopLiveLocation = async (userId, groupId) => {
    const now = new Date().toISOString()

    // Delete live_locations row so exact GPS coordinates are not retained after sharing stops
    const { data, error } = await supabase
        .from('live_locations')
        .delete()
        .eq('user_id', userId)
        .eq('group_id', groupId)
        .eq('is_active', true)
        .select('id, user_id, group_id')
        .maybeSingle()

    if (error) {
        throw error
    }

    if (!data) {
        return null
    }

    return {
        id: data.id,
        user_id: data.user_id,
        group_id: data.group_id,
        is_active: false,
        updated_at: now
    }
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

export const stopUserLocationSharing = async (userId, reason = 'ACCOUNT_SUSPENSION') => {
    if (!userId) {
        throw new Error('User ID is required')
    }

    const { count, error } = await supabase
        .from('live_locations')
        .delete({ count: 'exact' })
        .eq('user_id', userId)

    if (error) throw error

    if (reason === 'ACCOUNT_DELETION') {
        const { error: pinDeleteError } = await supabase
            .from('location_pins')
            .delete()
            .eq('user_id', userId)

        if (pinDeleteError) throw pinDeleteError
    }

    return {
        success: true,
        message: 'Location sharing stopped successfully',
        stopped_count: count ?? 0
    }
}

export const deleteGroupLocationData = async (groupId) => {
    const { data, error } = await supabase
        .schema('location_service')
        .rpc('delete_group_location_data', {
            p_group_id: groupId
        })
        .single()

    if (error) throw error

    return {
        success: true,
        message: 'Group location data deleted successfully',
        deleted_live_locations_count: data.deleted_live_locations_count,
        deleted_pins_count: data.deleted_pins_count
    }
}

export const stopMemberLocation = async (groupId, userId) => {
    const { count, error } = await supabase
        .from('live_locations')
        .delete({ count: 'exact' })
        .eq('group_id', groupId)
        .eq('user_id', userId)

    if (error) throw error

    const { error: pinDeleteError } = await supabase
        .from('location_pins')
        .delete()
        .eq('group_id', groupId)
        .eq('user_id', userId)

    if (pinDeleteError) throw pinDeleteError

    return {
        success: true,
        message: 'Member location sharing stopped',
        stopped_count: count ?? 0
    }
}
