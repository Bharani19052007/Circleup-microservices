import { expenseHttp } from "./http.js";

export const expenseService = {
  async getCard({ groupId, kind, entityId }, signal) {
    const { data } = await expenseHttp.get(`/groups/${groupId}/cards/${kind}/${entityId}`, { signal });
    return data.data;
  },

  async watch(groupId, since, signal) {
    const { data } = await expenseHttp.get(`/groups/${groupId}/events`, {
      params: { since }, signal, timeout: 35000,
    });
    return data;
  },

  async createExpense(payload) {
    const { data } = await expenseHttp.post("/", payload);
    return data.data;
  },

  async listGroupExpenses(groupId, params = {}) {
    const { data } = await expenseHttp.get(`/groups/${groupId}`, { params });
    return data.data;
  },

  async getExpenseDetails(expenseId) {
    const { data } = await expenseHttp.get(`/${expenseId}`);
    return data.data;
  },

  async updateExpense(expenseId, payload) {
    const { data } = await expenseHttp.patch(`/${expenseId}`, payload);
    return data.data;
  },

  async voidExpense(expenseId, { reason = null, version = null } = {}) {
    const { data } = await expenseHttp.post(`/${expenseId}/void`, { reason, version });
    return data.data;
  },

  async attachReceipt(expenseId, mediaId) {
    const { data } = await expenseHttp.post(`/${expenseId}/receipts`, { mediaId });
    return data.data;
  },

  async removeReceipt(expenseId, receiptId) {
    const { data } = await expenseHttp.delete(`/${expenseId}/receipts/${receiptId}`);
    return data.data;
  },

  async getGroupBalances(groupId, currency = undefined) {
    const { data } = await expenseHttp.get(`/groups/${groupId}/balances`, {
      params: currency ? { currency } : undefined,
    });
    return data.data;
  },

  async getMyBalance(groupId, currency = undefined) {
    const { data } = await expenseHttp.get(`/groups/${groupId}/balances/me`, {
      params: currency ? { currency } : undefined,
    });
    return data.data;
  },

  async recordSettlement(groupId, payload) {
    const { data } = await expenseHttp.post(`/groups/${groupId}/settlements`, payload);
    return data.data;
  },

  async confirmSettlement(settlementId) {
    const { data } = await expenseHttp.post(`/settlements/${settlementId}/confirm`, {});
    return data.data;
  },

  async cancelSettlement(settlementId, reason = null) {
    const { data } = await expenseHttp.post(`/settlements/${settlementId}/cancel`, { reason });
    return data.data;
  },

  async listSettlements(groupId, params = {}) {
    const { data } = await expenseHttp.get(`/groups/${groupId}/settlements`, { params });
    return data.data;
  },

  async listGroupHistory(groupId, params = {}) {
    const { data } = await expenseHttp.get(`/groups/${groupId}/history`, { params });
    return data.data;
  },
};
