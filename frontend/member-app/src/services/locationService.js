import { locationHttp } from "./http";

export const locationService = {
  async getLiveLocations(groupId) {
    const { data } = await locationHttp.get(`/location/live/${groupId}`);
    return data.data ?? [];
  },

  async startSharing({ groupId, latitude, longitude, duration }) {
    const { data } = await locationHttp.post("/location/start", {
      groupId,
      latitude,
      longitude,
      duration,
    });
    return data.data;
  },

  async updateSharing({ groupId, latitude, longitude }) {
    const { data } = await locationHttp.patch("/location/update", {
      groupId,
      latitude,
      longitude,
    });
    return data.data;
  },

  async stopSharing(groupId) {
    const { data } = await locationHttp.post("/location/stop", { groupId });
    return data.data;
  },

  async getPins(groupId) {
    const { data } = await locationHttp.get(`/location/pins/${groupId}`);
    return data.data ?? [];
  },

  async createPin({ groupId, latitude, longitude, label }) {
    const { data } = await locationHttp.post("/location/pin", {
      groupId,
      latitude,
      longitude,
      label,
    });
    return data.data;
  },

  async deletePin(pinId) {
    const { data } = await locationHttp.delete(`/location/pin/${pinId}`);
    return data;
  },
};
