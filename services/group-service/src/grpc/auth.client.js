import { callPeer, checkId } from "./peer.client.js";

export async function getUserProfile(userId) {
    return callPeer("AUTH", "getUserProfile", { user_id: checkId(userId) });
}

export async function getUsersByIds(ids) {
    if (!Array.isArray(ids) || !ids.length || ids.length > 100) throw new TypeError("Expected 1 to 100 user IDs");
    return callPeer("AUTH", "getUsersByIds", { user_ids: [...new Set(ids.map(checkId))] });
}

export async function checkUserStatus(userId) {
    return callPeer("AUTH", "checkUserStatus", { user_id: checkId(userId) });
}
