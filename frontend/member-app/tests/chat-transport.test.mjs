import test from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";

import { createChatStore } from "../src/store/chatStore.js";
import { createMessagingTransport } from "../src/features/chats/chatTransport.js";

const ME = "11111111-1111-4111-8111-111111111111";
const PEER = "22222222-2222-4222-8222-222222222222";
const CONV_1 = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";

function createFakeAuthStore(initialToken = "jwt-1") {
  let state = { accessToken: initialToken, user: { id: ME }, profile: { id: ME } };
  const listeners = new Set();
  return {
    getState: () => state,
    setToken: (accessToken) => {
      const prev = state;
      state = { ...state, accessToken };
      for (const fn of listeners) fn(state, prev);
    },
    subscribe: (fn) => {
      listeners.add(fn);
      return () => listeners.delete(fn);
    },
  };
}

function createFakeSocket() {
  const emitter = new EventEmitter();
  const emitted = [];
  const socket = {
    connected: false,
    auth: null,
    emitted,
    on: (ev, fn) => emitter.on(ev, fn),
    removeAllListeners: () => emitter.removeAllListeners(),
    listenerCount: (ev) => emitter.listenerCount(ev),
    trigger: (ev, payload) => emitter.emit(ev, payload),
    connect: () => {
      socket.connected = true;
      emitter.emit("connect");
    },
    disconnect: () => {
      socket.connected = false;
      emitter.emit("disconnect", "io client disconnect");
    },
    emit: (ev, payload, ack) => {
      emitted.push({ ev, payload, ack });
    },
  };
  return socket;
}

test("chatTransport avoids duplicate listeners, handles auth refresh/expiry, and resets on logout", async () => {
  const chatStore = createChatStore();
  const authStore = createFakeAuthStore("jwt-initial");
  const socketsCreated = [];

  const transport = createMessagingTransport({
    storeApi: chatStore,
    authStoreApi: authStore,
    refreshTokenFn: async () => "jwt-refreshed",
    ioClient: (_url, opts) => {
      const sock = createFakeSocket();
      sock.auth = opts.auth;
      socketsCreated.push(sock);
      return sock;
    },
  });

  const unsub1 = transport.initAuthSubscription();
  const unsub2 = transport.initAuthSubscription();
  assert.equal(socketsCreated.length, 1);

  const sock = socketsCreated[0];
  assert.equal(sock.listenerCount("message:new"), 1);
  sock.connect();
  assert.equal(chatStore.getState().connectionStatus, "connected");

  // Token rotation emits auth:refresh over connected socket without spawning duplicate sockets
  authStore.setToken("jwt-rotated");
  const refreshEmit = sock.emitted.find((e) => e.ev === "auth:refresh");
  assert.ok(refreshEmit);
  assert.equal(refreshEmit.payload.token, "jwt-rotated");
  assert.equal(socketsCreated.length, 1);
  refreshEmit.ack({ ok: true });

  // auth:expired triggers refreshTokenFn and reconnects with refreshed token
  sock.connected = false;
  sock.trigger("auth:expired");
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(sock.auth.token, "jwt-refreshed");
  assert.equal(sock.connected, true);

  // Logout clears state and disconnects socket
  chatStore.getState().upsertConversation({ id: CONV_1, type: "direct", direct_pair_key: `${ME}:${PEER}` });
  authStore.setToken(null);
  assert.equal(sock.connected, false);
  assert.equal(chatStore.getState().connectionStatus, "disconnected");
  assert.deepEqual(chatStore.getState().conversationsById, {});

  unsub1();
  unsub2();
});

test("chatTransport handles optimistic send/retry/discard, reconnect sync, receipts, and typing", async () => {
  const chatStore = createChatStore();
  const authStore = createFakeAuthStore("jwt-1");
  let sock;
  let seqCounter = 0;

  const restService = {
    listConversations: async () => ({ conversations: [{ id: CONV_1, type: "direct", direct_pair_key: `${ME}:${PEER}` }] }),
    listMessages: async () => ({ messages: [{ id: "m1", seq: 1, senderId: PEER, clientMsgId: "c1", body: "Initial" }], hasMore: false, nextCursorSeq: 1 }),
    getReadWatermarks: async () => [],
    sendMessage: async () => {
      throw new Error("REST fallback unavailable");
    },
  };

  let failNextSendAck = true;
  const transport = createMessagingTransport({
    storeApi: chatStore,
    authStoreApi: authStore,
    restService,
    uuidFn: () => `uuid-${++seqCounter}`,
    ioClient: (_url, opts) => {
      sock = createFakeSocket();
      sock.auth = opts.auth;
      const origEmit = sock.emit.bind(sock);
      sock.emit = (ev, payload, ack) => {
        origEmit(ev, payload, ack);
        if (ev === "conversation:join") {
          ack?.({ ok: true, data: { conversationId: payload.conversationId, onlineUserIds: [PEER] } });
        } else if (ev === "conversation:sync") {
          ack?.({
            ok: true,
            data: {
              synced: [{
                conversationId: CONV_1,
                messages: [{ id: "m2", seq: 2, senderId: PEER, clientMsgId: "c2", body: "Missed during offline" }],
              }],
            },
          });
        } else if (ev === "message:send") {
          if (failNextSendAck) {
            ack?.({ ok: false, error: { code: "DB_ERROR", message: "Transaction rolled back" } });
          } else {
            ack?.({
              ok: true,
              data: {
                id: "m3",
                conversationId: CONV_1,
                seq: 3,
                senderId: ME,
                clientMsgId: payload.clientMsgId,
                body: payload.body,
                createdAt: new Date().toISOString(),
              },
            });
          }
        } else if (ev === "message:delivered" || ev === "message:read") {
          ack?.({ ok: true, data: {} });
        }
      };
      return sock;
    },
  });

  const cleanup = transport.initAuthSubscription();
  sock.connect();

  await transport.loadConversations();
  await transport.openConversation(CONV_1);
  assert.equal(chatStore.getState().presenceByUserId[PEER].status, "online");
  assert.equal(chatStore.getState().messagesByChat[CONV_1].length, 1);

  // Simulated reconnect triggers conversation:join + conversation:sync
  sock.connected = false;
  sock.connect();
  await new Promise((r) => setTimeout(r, 20));
  assert.deepEqual(chatStore.getState().messagesByChat[CONV_1].map((m) => m.seq), [1, 2]);
  for (const event of ["message:delivered", "message:read"]) {
    assert.ok(sock.emitted.some(({ ev, payload }) =>
      ev === event && payload.conversationId === CONV_1 && payload.upToSeq === 2));
  }

  // Optimistic send failure marks bubble failed, then retry reuses exact clientMsgId and succeeds
  await assert.rejects(() => transport.sendMessage(CONV_1, { text: "Retryable msg" }), /Transaction rolled back/);
  const failedBubble = chatStore.getState().messagesByChat[CONV_1].find((m) => m.deliveryState === "failed");
  assert.ok(failedBubble);
  const failedClientId = failedBubble.clientMsgId;

  failNextSendAck = false;
  await transport.retryMessage(CONV_1, failedClientId);
  const upgraded = chatStore.getState().messagesByChat[CONV_1].find((m) => m.clientMsgId === failedClientId);
  assert.equal(upgraded.id, "m3");
  assert.equal(upgraded.seq, 3);
  assert.equal(upgraded.deliveryState, "sent");

  // Incoming peer message auto-emits message:delivered (and message:read when visible)
  sock.trigger("message:new", {
    conversationId: CONV_1,
    message: { id: "m4", seq: 4, senderId: PEER, clientMsgId: "c4", body: "Incoming ping" },
  });
  await new Promise((r) => setTimeout(r, 10));
  assert.ok(sock.emitted.some((e) => e.ev === "message:delivered" && e.payload.upToSeq === 4));

  // Typing emit & stop
  transport.startTyping(CONV_1);
  assert.ok(sock.emitted.some((e) => e.ev === "typing:start" && e.payload.conversationId === CONV_1));
  transport.leaveConversation(CONV_1);
  assert.ok(sock.emitted.some((e) => e.ev === "typing:stop" && e.payload.conversationId === CONV_1));
  assert.ok(sock.emitted.some((e) => e.ev === "conversation:leave" && e.payload.conversationId === CONV_1));

  // Discard failed optimistic message works cleanly
  failNextSendAck = true;
  await assert.rejects(() => transport.sendMessage(CONV_1, { text: "Discard me" }));
  const toDiscard = chatStore.getState().messagesByChat[CONV_1].find((m) => m.deliveryState === "failed");
  transport.discardFailedMessage(CONV_1, toDiscard.clientMsgId);
  assert.equal(
    chatStore.getState().messagesByChat[CONV_1].some((m) => m.clientMsgId === toDiscard.clientMsgId),
    false
  );

  transport.disconnect({ clearState: true });
  cleanup();
});

test("chatTransport automatically refreshes JWT and retries message:send on 401 GROUP_AUTHENTICATION_FAILED", async () => {
  const chatStore = createChatStore();
  const authStore = createFakeAuthStore("jwt-stale");
  let sock;

  const transport = createMessagingTransport({
    storeApi: chatStore,
    authStoreApi: authStore,
    refreshTokenFn: async () => "jwt-fresh",
    ioClient: (_url, opts) => {
      sock = createFakeSocket();
      sock.auth = opts.auth;
      const origEmit = sock.emit.bind(sock);
      sock.emit = (ev, payload, ack) => {
        origEmit(ev, payload, ack);
        if (ev === "auth:refresh") {
          sock.auth = { token: payload.token };
          ack?.({ ok: true });
        } else if (ev === "message:send") {
          if (sock.auth?.token === "jwt-stale") {
            ack?.({
              ok: false,
              error: { statusCode: 401, code: "GROUP_AUTHENTICATION_FAILED", message: "Group service authentication failed" },
            });
          } else {
            ack?.({
              ok: true,
              data: {
                id: "m-recovered",
                conversationId: CONV_1,
                seq: 1,
                senderId: ME,
                clientMsgId: payload.clientMsgId,
                body: payload.body,
                createdAt: new Date().toISOString(),
              },
            });
          }
        }
      };
      return sock;
    },
  });

  const cleanup = transport.initAuthSubscription();
  sock.connect();

  const sent = await transport.sendMessage(CONV_1, { text: "Recovered after 401" });
  assert.equal(sent.id, "m-recovered");
  assert.equal(sock.auth.token, "jwt-fresh");
  assert.equal(sock.emitted.filter((e) => e.ev === "auth:refresh").length, 1);
  assert.equal(sock.emitted.filter((e) => e.ev === "message:send").length, 2);

  transport.disconnect({ clearState: true });
  cleanup();
});
