import { paymentHttp } from "./http.js";

export function createPaymentService(client = paymentHttp) {
  return {
    async listRequests(groupId, params = {}) {
      const { data } = await client.get(`/groups/${groupId}/requests`, { params });
      return data.data;
    },

    async createRequest(groupId, payload) {
      const { data } = await client.post(`/groups/${groupId}/requests`, payload);
      return data.data;
    },

    async getRequestDetails(requestId) {
      const { data } = await client.get(`/requests/${requestId}`);
      return data.data;
    },

    async cancelRequest(requestId, reason = "") {
      const { data } = await client.post(`/requests/${requestId}/cancel`, reason ? { reason } : {});
      return data.data;
    },

    async createAttempt(requestId, clientAttemptId) {
      const { data } = await client.post(`/requests/${requestId}/attempts`, { clientAttemptId });
      return { attempt: data.data, checkoutLabel: data.checkoutLabel || "SANDBOX TEST PAYMENT" };
    },

    async simulateSandboxAttempt(attemptId, outcome = "captured") {
      const { data } = await client.post(`/attempts/${attemptId}/sandbox-simulate`, { outcome });
      return data.data;
    },

    async listTransactions(groupId, params = {}) {
      const { data } = await client.get(`/groups/${groupId}/transactions`, { params });
      return data.data;
    },

    async requestRefund(transactionId, payload) {
      const { data } = await client.post(`/transactions/${transactionId}/refunds`, payload);
      return data.data;
    },

    async getCard(card, signal) {
      const { data } = await client.get(`/groups/${card.groupId}/cards/${card.entityId}`, { signal });
      return data.data;
    },

    async watch(groupId, since, signal) {
      const { data } = await client.get(`/groups/${groupId}/events`, {
        params: since ? { since } : undefined,
        timeout: 28_000,
        signal,
      });
      return data;
    },
  };
}

export const paymentService = createPaymentService();
