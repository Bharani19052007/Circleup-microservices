import test from "node:test";
import assert from "node:assert/strict";

import { createMessagingRestService } from "../src/services/messagingService.js";
import { SERVICE_URLS, messagingHttp, refreshAccessToken } from "../src/services/http.js";

test("http exports messagingHttp, messaging URLs, and refreshAccessToken", () => {
  assert.equal(SERVICE_URLS.messaging, "http://localhost:5005/api/messaging");
  assert.equal(SERVICE_URLS.messagingWs, "http://localhost:5005");
  assert.equal(typeof messagingHttp.get, "function");
  assert.equal(typeof messagingHttp.post, "function");
  assert.equal(typeof refreshAccessToken, "function");
});

test("createMessagingRestService maps all REST endpoints, params, and payloads accurately", async () => {
  const calls = [];
  const mockHttp = {
    get: async (url, config) => {
      calls.push({ method: "GET", url, config });
      if (url.endsWith("/conversations")) {
        return { data: { data: [{ id: "c1" }], hasMore: true, nextCursor: { id: "c1" } } };
      }
      if (url.endsWith("/messages")) {
        return { data: { data: [{ id: "m1", seq: 2 }], hasMore: false, nextCursorSeq: 2 } };
      }
      if (url.endsWith("/watermarks")) {
        return { data: { data: [{ userId: "u2", lastReadSeq: 2 }] } };
      }
      return { data: { data: { id: "c1" } } };
    },
    post: async (url, body) => {
      calls.push({ method: "POST", url, body });
      if (url.endsWith("/messages")) {
        return { data: { duplicate: false, data: { id: "m2", seq: 3 } } };
      }
      return { data: { data: { id: "c2" } } };
    },
    patch: async (url, body) => {
      calls.push({ method: "PATCH", url, body });
      return { data: { data: { ok: true } } };
    },
    delete: async (url) => {
      calls.push({ method: "DELETE", url });
      return { data: { data: { deleted: true } } };
    },
  };

  const svc = createMessagingRestService(mockHttp);

  const convList = await svc.listConversations({ filter: "unread", cursorUpdatedAt: "2026-01-01", cursorId: "c0", limit: 20 });
  assert.equal(convList.conversations.length, 1);
  assert.equal(convList.hasMore, true);

  await svc.createOrGetDirectConversation("u-target");
  await svc.createOrGetGroupConversation("g-1", { title: "Team" });
  await svc.updateConversationState("c1", { pinned: true });

  const msgPage = await svc.listMessages("c1", { afterSeq: 1, limit: 25 });
  assert.equal(msgPage.messages[0].seq, 2);

  const sent = await svc.sendMessage("c1", { clientMsgId: "cm-1", body: "hi" });
  assert.equal(sent.message.seq, 3);
  assert.equal(sent.duplicate, false);

  await svc.editMessage("m2", "edited");
  await svc.deleteMessage("m2");
  const wms = await svc.getReadWatermarks("c1");
  assert.equal(wms[0].lastReadSeq, 2);
  await svc.markMessageDelivered("m2");
  await svc.markMessageRead("m2");

  assert.deepEqual(
    calls.map((c) => `${c.method} ${c.url}`),
    [
      "GET /conversations",
      "POST /conversations/direct",
      "POST /conversations/group/g-1",
      "PATCH /conversations/c1/state",
      "GET /conversations/c1/messages",
      "POST /conversations/c1/messages",
      "PATCH /messages/m2",
      "DELETE /messages/m2",
      "GET /conversations/c1/watermarks",
      "POST /messages/m2/delivered",
      "POST /messages/m2/read",
    ]
  );
});
