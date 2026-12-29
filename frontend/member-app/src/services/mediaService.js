import { mediaHttp } from "./http.js";

export function createMediaService(client = mediaHttp) {
  return {
    async getGroupMedia(groupId) {
      const { data } = await client.get(`/group/${groupId}`);
      return data.data ?? [];
    },

    async getGroupStorageUsage(groupId) {
      const { data } = await client.get(`/group/${groupId}/storage`);
      return data.data;
    },

    async getDownloadUrl(mediaId) {
      const { data } = await client.get(`/download/${mediaId}`);
      return data.data;
    },

    async uploadImage({ file, groupId, onProgress }) {
      const formData = new FormData();
      formData.append("image", file);
      formData.append("groupId", groupId);

      const { data } = await client.post("/upload", formData, {
        headers: { "Content-Type": "multipart/form-data" },
        timeout: 60_000,
        onUploadProgress: (evt) => {
          if (onProgress && evt.total) {
            onProgress(Math.round((evt.loaded * 100) / evt.total));
          }
        },
      });
      return data.data;
    },

    async deleteMedia(mediaId) {
      const { data } = await client.delete(`/${mediaId}`);
      return data;
    },
  };
}

export const mediaService = createMediaService();
