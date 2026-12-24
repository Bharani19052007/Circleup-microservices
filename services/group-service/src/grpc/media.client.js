import { callPeer, checkId } from "./peer.client.js";

// Call only after authorizing the actor in Group Service.
function groupMethod(method) {
    return async groupId => callPeer("MEDIA", method, { group_id: checkId(groupId) });
}

export const getGroupStorageUsage = groupMethod("getGroupStorageUsage");
export const getGroupMediaCount = groupMethod("getGroupMediaCount");
export const getGroupMediaSummary = groupMethod("getGroupMediaSummary");
export const getGroupMedia = groupMethod("getGroupMedia");
export const getGroupProfileMedia = groupMethod("getGroupProfileMedia");
export const deleteGroupProfileMedia = groupMethod("deleteGroupProfileMedia");
export const deleteGroupMedia = groupMethod("deleteGroupMedia");

export async function getMemberStorageUsage(groupId, userId) {
    return callPeer("MEDIA", "getMemberStorageUsage", {
        group_id: checkId(groupId), user_id: checkId(userId)
    });
}

export async function updateGroupProfileMedia(groupId, mediaId) {
    return callPeer("MEDIA", "updateGroupProfileMedia", {
        group_id: checkId(groupId), media_id: checkId(mediaId)
    });
}
