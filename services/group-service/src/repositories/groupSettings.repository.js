import supabase from "../config/supabase.js";

async function call(name, args) {
    const { data, error } = await supabase.rpc(name, args);
    if (error) throw error;
    return data;
}

export function transferOwnership(groupId, actorId, newOwnerId) {
    return call("transfer_group_ownership", {
        p_group_id: groupId, p_actor_id: actorId, p_new_owner_id: newOwnerId
    });
}

export function getStorage(groupId, actorId) {
    return call("get_group_storage", { p_group_id: groupId, p_actor_id: actorId });
}

export function setLimit(groupId, actorId, bytes) {
    return call("set_group_storage_limit", {
        p_group_id: groupId, p_actor_id: actorId, p_limit_bytes: bytes
    });
}
