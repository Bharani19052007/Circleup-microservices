import supabase from "../config/supabase.js";

export async function createGroup(name, description, ownerId) {

    const { data, error } = await supabase.rpc(
        "create_group",
        {
            p_name: name,
            p_description: description,
            p_owner_id: ownerId
        }
    );

    if (error) {
        throw error;
    }

    return data;
}

export async function getMyGroups(userId) {

    const { data, error } = await supabase
        .from("group_members")
        .select(`
            role,
            joined_at,
            groups (
                id,
                name,
                description,
                owner_id,
                created_at,
                updated_at
            )
        `)
        .eq("user_id", userId)
        .order("joined_at", { ascending: false });

    if (error) {
        throw error;
    }

    return data.map(member => ({
        ...member.groups,
        role: member.role,
        joined_at: member.joined_at
    }));
}

export async function getGroupById(groupId, userId) {

    const { data, error } = await supabase
        .from("group_members")
        .select(`
            role,
            joined_at,
            groups (
                id,
                name,
                description,
                owner_id,
                created_at,
                updated_at
            )
        `)
        .eq("group_id", groupId)
        .eq("user_id", userId)
        .maybeSingle();

    if (error) {
        throw error;
    }

    if (!data || !data.groups) {
        return null;
    }

    return {
        ...data.groups,
        role: data.role,
        joined_at: data.joined_at
    };
}

export async function updateGroup(groupId, userId, updates) {

    const { data, error } = await supabase
        .from("groups")
        .update({
            ...updates,
            updated_at: new Date().toISOString()
        })
        .eq("id", groupId)
        .eq("owner_id", userId)
        .select()
        .maybeSingle();

    if (error) {
        throw error;
    }

    return data;
}

export async function deleteGroup(groupId, userId) {

    const { data, error } = await supabase
        .from("groups")
        .delete()
        .eq("id", groupId)
        .eq("owner_id", userId)
        .select("id, name")
        .maybeSingle();

    if (error) {
        throw error;
    }

    return data;
}

export async function findGroupMembership(groupId, userId) {

    const { data, error } = await supabase
        .from("group_members")
        .select("id, role")
        .eq("group_id", groupId)
        .eq("user_id", userId)
        .maybeSingle();

    if (error) {
        throw error;
    }

    return data;
}


export async function getGroupMembers(groupId) {

    const { data, error } = await supabase
        .from("group_members")
        .select("id, group_id, user_id, role, joined_at")
        .eq("group_id", groupId)
        .order("joined_at", { ascending: true });

    if (error) {
        throw error;
    }

    return data;
}
// Remove a member from a group
export async function removeGroupMember(
    groupId,
    actorId,
    targetUserId
) {

    // 1. Call Supabase SQL function
    const { data, error } = await supabase.rpc(
        "remove_group_member",
        {
            p_group_id: groupId,
            p_actor_id: actorId,
            p_target_user_id: targetUserId
        }
    );

    // 2. Handle database errors
    if (error) {
        throw error;
    }

    // 3. Return removed membership details
    return data;
}
// Allow an authenticated member to leave a group
export async function leaveGroup(groupId, userId) {

    // 1. Call Supabase SQL function
    const { data, error } = await supabase.rpc(
        "leave_group",
        {
            p_group_id: groupId,
            p_user_id: userId
        }
    );

    // 2. Handle database errors
    if (error) {
        throw error;
    }

    // 3. Return removed membership details
    return data;
}   