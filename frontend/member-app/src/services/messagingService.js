import { messagingHttp } from "./http.js";

/**
 * Factory creating the Messaging REST client (accepts custom Axios instance for unit tests).
 */
export function createMessagingRestService(http = messagingHttp) {
  return {
    async listConversations({ filter = "all", cursorUpdatedAt = null, cursorId = null, limit = 30 } = {}) {
      const params = { filter, limit };
      if (cursorUpdatedAt && cursorId) {
        params.cursorUpdatedAt = cursorUpdatedAt;
        params.cursorId = cursorId;
      }
      const { data } = await http.get("/conversations", { params });
      return {
        conversations: data?.data ?? [],
        hasMore: Boolean(data?.hasMore),
        nextCursor: data?.nextCursor ?? null,
      };
    },

    async createOrGetDirectConversation(recipientUserId) {
      const { data } = await http.post("/conversations/direct", { recipientUserId });
      return data.data;
    },

    async createOrGetGroupConversation(groupId, payload = {}) {
      const { data } = await http.post(`/conversations/group/${groupId}`, payload);
      return data.data;
    },

    async getConversation(conversationId) {
      const { data } = await http.get(`/conversations/${conversationId}`);
      return data.data;
    },

    async updateConversationState(conversationId, patch) {
      const { data } = await http.patch(`/conversations/${conversationId}/state`, patch);
      return data.data;
    },

    async listMessages(conversationId, { beforeSeq = null, afterSeq = null, limit = 50 } = {}) {
      const params = { limit };
      if (beforeSeq !== null && beforeSeq !== undefined) {
        params.beforeSeq = beforeSeq;
      }
      if (afterSeq !== null && afterSeq !== undefined) {
        params.afterSeq = afterSeq;
      }
      const { data } = await http.get(`/conversations/${conversationId}/messages`, { params });
      return {
        messages: data?.data ?? [],
        hasMore: Boolean(data?.hasMore),
        nextCursorSeq: data?.nextCursorSeq ?? null,
      };
    },

    async sendMessage(conversationId, payload) {
      const { data } = await http.post(`/conversations/${conversationId}/messages`, payload);
      return {
        message: data.data,
        duplicate: Boolean(data?.duplicate),
      };
    },

    async editMessage(messageId, body) {
      const { data } = await http.patch(`/messages/${messageId}`, { body });
      return data.data;
    },

    async deleteMessage(messageId) {
      const { data } = await http.delete(`/messages/${messageId}`);
      return data.data;
    },

    async getReadWatermarks(conversationId) {
      const { data } = await http.get(`/conversations/${conversationId}/watermarks`);
      return data?.data ?? [];
    },

    async markMessageDelivered(messageId) {
      const { data } = await http.post(`/messages/${messageId}/delivered`);
      return data.data;
    },

    async markMessageRead(messageId) {
      const { data } = await http.post(`/messages/${messageId}/read`);
      return data.data;
    },
  };
}

export const messagingService = createMessagingRestService();
