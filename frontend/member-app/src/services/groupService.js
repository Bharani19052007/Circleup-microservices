import { groupHttp } from "./http";

export const groupService = {
  async getMyGroups() {
    const { data } = await groupHttp.get("/api/groups");
    return data.data ?? [];
  },

  async getGroupById(groupId) {
    const { data } = await groupHttp.get(`/api/groups/${groupId}`);
    return data.data;
  },

  async createGroup(payload) {
    const { data } = await groupHttp.post("/api/groups", payload);
    return data.data;
  },

  async updateGroup(groupId, payload) {
    const { data } = await groupHttp.patch(`/api/groups/${groupId}`, payload);
    return data.data;
  },

  async deleteGroup(groupId) {
    const { data } = await groupHttp.delete(`/api/groups/${groupId}`);
    return data;
  },

  async getGroupMembers(groupId) {
    const { data } = await groupHttp.get(`/api/groups/${groupId}/members`);
    return data.data ?? [];
  },

  async removeMember(groupId, userId) {
    const { data } = await groupHttp.delete(`/api/groups/${groupId}/members/${userId}`);
    return data;
  },

  async leaveGroup(groupId) {
    const { data } = await groupHttp.delete(`/api/groups/${groupId}/leave`);
    return data;
  },

  async transferOwnership(groupId, new_owner_id) {
    const { data } = await groupHttp.patch(`/api/groups/${groupId}/transfer-ownership`, {
      new_owner_id,
    });
    return data;
  },

  async getGroupStorage(groupId) {
    const { data } = await groupHttp.get(`/api/groups/${groupId}/storage`);
    return data.data;
  },

  async getGroupInvitations(groupId) {
    const { data } = await groupHttp.get(`/api/groups/${groupId}/invitations`);
    return data.data ?? [];
  },

  async createInvitation(groupId, payload) {
    const { data } = await groupHttp.post(`/api/groups/${groupId}/invitations`, payload);
    return data.data;
  },

  async getMyInvitations() {
    const { data } = await groupHttp.get("/api/invitations");
    return data.data ?? [];
  },

  async joinByLink(token) {
    const { data } = await groupHttp.post("/api/invitations/join", { token });
    return data.data;
  },

  async acceptInvitation(invitationId) {
    const { data } = await groupHttp.post(`/api/invitations/${invitationId}/accept`);
    return data.data;
  },

  async declineInvitation(invitationId) {
    const { data } = await groupHttp.post(`/api/invitations/${invitationId}/decline`);
    return data.data;
  },

  async revokeInvitation(invitationId) {
    const { data } = await groupHttp.post(`/api/invitations/${invitationId}/revoke`);
    return data.data;
  },
};
