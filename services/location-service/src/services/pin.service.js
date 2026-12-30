import supabase from '../config/supabase.js'
import { isValidUuid, normalizeUuid } from '../utils/grpcUtils.js'

export const createLocationPin = async (
    userId,
    groupId,
    latitude,
    longitude,
    label,
    options = {},
    dbClient = supabase
) => {
    const enforceGeneration = options?.enforceGeneration !== undefined
        ? options.enforceGeneration === true
        : (process.env.LOCATION_ENFORCE_MEMBERSHIP_GENERATION ?? '').trim().toLowerCase() === 'true'
    const rawMembershipId = options?.membershipId
    let membershipId = null
    if (rawMembershipId !== undefined && rawMembershipId !== null && rawMembershipId !== '') {
        if (!isValidUuid(rawMembershipId)) {
            throw new Error('Invalid membership generation ID')
        }
        membershipId = normalizeUuid(rawMembershipId)
    }
    if (enforceGeneration && !membershipId) {
        throw new Error('Membership generation ID is required')
    }

    const payload = {
        user_id: userId,
        group_id: groupId,
        latitude,
        longitude,
        label: typeof label === 'string' ? label.trim() : label
    }
    if (membershipId) {
        payload.membership_id = membershipId
    }

    const { data, error } = await dbClient
        .from('location_pins')
        .insert(payload)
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