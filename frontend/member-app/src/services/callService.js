import { groupHttp } from "./http";

/**
 * Group calling REST API wrapper (docs/LIVEKIT_API_CONTRACTS.md).
 * Tokens returned by joinCall() MUST remain strictly in memory — never persist
 * them in localStorage, sessionStorage, URLs, or logs.
 */
export const callService = {
  async getActiveCall(groupId) {
    try {
      const { data } = await groupHttp.get(`/api/groups/${groupId}/calls/active`);
      return data?.data ?? null;
    } catch (error) {
      if (error?.response?.status === 404) {
        return null;
      }
      throw error;
    }
  },

  async startCall(groupId, type) {
    const { data } = await groupHttp.post(`/api/groups/${groupId}/calls`, { type });
    return data?.data ?? null;
  },

  async getCallDetails(groupId, callId) {
    const { data } = await groupHttp.get(`/api/groups/${groupId}/calls/${callId}`);
    return data?.data ?? null;
  },

  async joinCall(groupId, callId) {
    const { data } = await groupHttp.post(`/api/groups/${groupId}/calls/${callId}/join`);
    return data?.data ?? null;
  },

  async leaveCall(groupId, callId) {
    const { data } = await groupHttp.post(`/api/groups/${groupId}/calls/${callId}/leave`);
    return data?.data ?? null;
  },

  async endCall(groupId, callId) {
    const { data } = await groupHttp.post(`/api/groups/${groupId}/calls/${callId}/end`);
    return data?.data ?? null;
  },
};
