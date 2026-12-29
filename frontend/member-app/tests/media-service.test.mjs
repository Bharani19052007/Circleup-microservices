import test from "node:test";
import assert from "node:assert/strict";

import { mediaHttp, authHttp } from "../src/services/http.js";
import { createMediaService } from "../src/services/mediaService.js";

test("mediaHttp uses extended 30s timeout while authHttp keeps 12s timeout", () => {
  assert.equal(mediaHttp.defaults.timeout, 30_000);
  assert.equal(authHttp.defaults.timeout, 12_000);
});

test("mediaService.uploadImage sets 60s request timeout and forwards upload progress", async () => {
  const calls = [];
  const mockClient = {
    post: async (url, body, config) => {
      calls.push({ url, body, config });
      config.onUploadProgress?.({ loaded: 50, total: 100 });
      return { data: { data: { id: "media-1" } } };
    },
  };

  const progressValues = [];
  const service = createMediaService(mockClient);
  const result = await service.uploadImage({
    file: new Blob(["hello"], { type: "image/png" }),
    groupId: "group-1",
    onProgress: (pct) => progressValues.push(pct),
  });

  assert.deepEqual(result, { id: "media-1" });
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, "/upload");
  assert.equal(calls[0].config.timeout, 60_000);
  assert.deepEqual(progressValues, [50]);
});
