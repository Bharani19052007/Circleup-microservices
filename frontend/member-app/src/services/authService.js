import { authHttp } from "./http";

export const authService = {
  async register({ email, password }) {
    const { data } = await authHttp.post("/register", { email, password });
    return data;
  },

  async login({ email, password }) {
    const { data } = await authHttp.post("/login", { email, password });
    return data;
  },

  async getOAuthConfig(redirectTo) {
    const params = redirectTo ? { redirect_to: redirectTo } : undefined;
    const { data } = await authHttp.get("/oauth/config", { params });
    return data.data;
  },

  async completeOAuth(accessToken) {
    const { data } = await authHttp.post(
      "/oauth/complete",
      {},
      { headers: { Authorization: `Bearer ${accessToken}` } }
    );
    return data;
  },

  async getMe() {
    const { data } = await authHttp.get("/me");
    return data.data;
  },

  async updateProfile(payload) {
    const { data } = await authHttp.patch("/me", payload);
    return data.data;
  },

  async changePassword({ current_password, new_password }) {
    const { data } = await authHttp.post("/change-password", {
      current_password,
      new_password,
    });
    return data;
  },

  async forgotPassword({ email }) {
    const { data } = await authHttp.post("/forgot-password", { email });
    return data;
  },

  async resetPassword({ access_token, refresh_token, new_password }) {
    const { data } = await authHttp.post("/reset-password", {
      access_token,
      refresh_token,
      new_password,
    });
    return data;
  },

  async logout() {
    const { data } = await authHttp.post("/logout");
    return data;
  },

  async suspendOwnAccount() {
    const { data } = await authHttp.patch("/account/suspend");
    return data;
  },

  async deleteOwnAccount() {
    const { data } = await authHttp.delete("/account");
    return data;
  },
};
