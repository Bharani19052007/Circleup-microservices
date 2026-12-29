import supabase from '../config/supabase.js'

export const createLocationPin = async (
    userId,
    groupId,
    latitude,
    longitude,
    label
) => {
    const { data, error } = await supabase
        .from('location_pins')
        .insert({
            user_id: userId,
            group_id: groupId,
            latitude,
            longitude,
            label: typeof label === 'string' ? label.trim() : label
        })
        .select('id, user_id, group_id, latitude, longitude, label, created_at')
        .single()

    if (error) {
        throw error
    }

    return data
}

export const getGroupPins = async (groupId) => {
    const { data, error } = await supabase
        .from('location_pins')
        .select('id, user_id, group_id, latitude, longitude, label, created_at')
        .eq('group_id', groupId)
        .order('created_at', { ascending: false })

    if (error) {
        throw error
    }

    return data
}

export const getOwnedPin = async (pinId, userId) => {
    const { data, error } = await supabase
        .from('location_pins')
        .select('id, group_id')
        .eq('id', pinId)
        .eq('user_id', userId)
        .maybeSingle()

    if (error) {
        throw error
    }

    return data
}

export const deleteLocationPin = async (pinId, userId, groupId) => {
    const { data, error } = await supabase
        .from('location_pins')
        .delete()
        .eq('id', pinId)
        .eq('user_id', userId)
        .eq('group_id', groupId)
        .select('id')
        .maybeSingle()

    if (error) {
        throw error
    }

    return data
}