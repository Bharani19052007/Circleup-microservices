import supabase from "../config/supabase.js";

// ==========================================
// 1. FIND GROUP BY ID
// ==========================================

export async function findGroupById(groupId) {

    const { data, error } = await supabase
        .from("groups")
        .select("id, name, owner_id")
        .eq("id", groupId)
        .maybeSingle();

    if (error) {
        throw error;
    }

    return data;
}


// ==========================================
// 2. FIND GROUP MEMBERSHIP
// ==========================================

export async function findGroupMembership(
    groupId,
    userId
) {

    const { data, error } = await supabase
        .from("group_members")
        .select("id, group_id, user_id, role, joined_at")
        .eq("group_id", groupId)
        .eq("user_id", userId)
        .maybeSingle();

    if (error) {
        throw error;
    }

    return data;
}


// ==========================================
// 3. GET GROUP STORAGE
// ==========================================

export async function getGroupStorage(
    groupId,
    userId
) {

    const { data, error } = await supabase
        .rpc("get_group_storage", {
            p_group_id: groupId,
            p_actor_id: userId
        });

    if (error) {
        throw error;
    }

    return data;
}

export async function getGroupRules(groupId, userId) {
    const { data, error } = await supabase.rpc("get_group_rules", {
        p_group_id: groupId,
        p_actor_id: userId
    });
    if (error) throw error;
    return data;
}

export async function findGroupMembershipsByIds(groupId, ids) {
    const { data, error } = await supabase.from("group_members")
        .select("user_id, role").eq("group_id", groupId).in("user_id", ids);
    if (error) throw error;
    return data;
}
