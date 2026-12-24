import { callPeer, checkId } from "./peer.client.js";

export async function getUserProfile(userId) {
    return callPeer("AUTH", "getUserProfile", { user_id: checkId(userId) });
}

export async function getUsersByIds(ids) {
    if (!Array.isArray(ids) || !ids.length) throw new TypeError("User IDs required");
    return callPeer("AUTH", "getUsersByIds", { user_ids: [...new Set(ids.map(checkId))] });
}
