
import supabase from "../config/supabase.js";

// 1. Find a group owned by the requesting user
export async function findOwnedGroup(groupId, userId) {

    const { data, error } = await supabase
        .from("groups")
        .select("id, name, owner_id")
        .eq("id", groupId)
        .eq("owner_id", userId)
        .maybeSingle();

    if (error) {
        throw error;
    }

    return data;
}

// 2. Create a new invitation
export async function createInvitation(invitationData) {

    const { data, error } = await supabase
        .from("group_invitations")
        .insert(invitationData)
        .select(`
            id,
            group_id,
            invited_by,
            invite_type,
            recipient,
            status,
            expires_at,
            created_at
        `)
        .single();

    if (error) {
        throw error;
    }

    return data;
}
