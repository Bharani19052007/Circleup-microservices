import test from "node:test";
import assert from "node:assert/strict";

import { createChatStore } from "../src/store/chatStore.js";

const ME = "11111111-1111-4111-8111-111111111111";
const PEER = "22222222-2222-4222-8222-222222222222";
const CONV_DM = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const GROUP_1 = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const CONV_GRP = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";

test("chatStore normalizes conversations, prevents duplicate messages, and sorts monotonically", () => {
  const store = createChatStore();

  store.getState().setConversations([
    {
      id: CONV_DM,
      type: "direct",
      direct_pair_key: `${ME}:${PEER}`,
      unread_count: 1,
      last_message_seq: 2,
    },
    {
      id: CONV_GRP,
      type: "group",
      group_id: GROUP_1,
      title: "Engineering",
      last_message_seq: 0,
    },
  ]);

  assert.equal(store.getState().groupIdToConversationId[GROUP_1], CONV_GRP);
  assert.equal(store.getState().conversationsById[CONV_DM].unreadCount, 1);

  // Optimistic message inserted with seq=null
  store.getState().addOptimisticMessage(CONV_DM, {
    id: "cm-1",
    clientMsgId: "cm-1",
    senderId: ME,
    body: "Hello optimistic",
  });
  assert.equal(store.getState().messagesByChat[CONV_DM].length, 1);
  assert.equal(store.getState().messagesByChat[CONV_DM][0].deliveryState, "sending");

  // Upgrade via message:ack, then duplicate message:new and sync replay must not duplicate
  const serverRow = {
    id: "msg-db-1",
    conversationId: CONV_DM,
    seq: 3,
    senderId: ME,
    clientMsgId: "cm-1",
    body: "Hello optimistic",
    createdAt: "2026-01-01T00:00:03.000Z",
  };
  store.getState().upsertMessage(CONV_DM, { ...serverRow, deliveryState: "sent" }, ME);
  store.getState().upsertMessage(CONV_DM, serverRow, ME);
  store.getState().mergeMessages(CONV_DM, [
    { id: "msg-db-0", seq: 1, senderId: PEER, clientMsgId: "cm-0", body: "Earlier" },
    serverRow,
  ], { currentUserId: ME });

  const msgs = store.getState().messagesByChat[CONV_DM];
  assert.equal(msgs.length, 2);
  assert.deepEqual(msgs.map((m) => m.seq), [1, 3]);
  assert.equal(msgs[1].id, "msg-db-1");
  assert.equal(msgs[1].deliveryState, "sent");
  assert.equal(store.getState().maxSeqByChat[CONV_DM], 3);
});

test("chatStore supports failed rollback/retry and monotonic delivery/read watermark progression", () => {
  const store = createChatStore();
  store.getState().upsertConversation({ id: CONV_DM, type: "direct", direct_pair_key: `${ME}:${PEER}` });

  store.getState().addOptimisticMessage(CONV_DM, {
    id: "cm-fail",
    clientMsgId: "cm-fail",
    senderId: ME,
    body: "Will fail",
  });
  store.getState().markMessageFailed(CONV_DM, "cm-fail", "Network offline");
  assert.equal(store.getState().messagesByChat[CONV_DM][0].deliveryState, "failed");
  assert.equal(store.getState().messagesByChat[CONV_DM][0].failureReason, "Network offline");

  store.getState().markMessageRetrying(CONV_DM, "cm-fail");
  assert.equal(store.getState().messagesByChat[CONV_DM][0].deliveryState, "sending");

  store.getState().removeOptimisticMessage(CONV_DM, "cm-fail");
  assert.equal(store.getState().messagesByChat[CONV_DM].length, 0);

  // Own sent message progression via watermarks
  store.getState().upsertMessage(CONV_DM, {
    id: "m-seq-2",
    seq: 2,
    senderId: ME,
    clientMsgId: "cm-2",
    body: "Track receipts",
  }, ME);
  assert.equal(store.getState().messagesByChat[CONV_DM][0].deliveryState, "sent");

  store.getState().applyReceiptUpdate({
    type: "delivered",
    conversationId: CONV_DM,
    userId: PEER,
    lastDeliveredSeq: 2,
    lastReadSeq: 0,
  }, ME);
  assert.equal(store.getState().messagesByChat[CONV_DM][0].deliveryState, "delivered");

  store.getState().applyReceiptUpdate({
    type: "read",
    conversationId: CONV_DM,
    userId: PEER,
    lastDeliveredSeq: 2,
    lastReadSeq: 2,
  }, ME);
  assert.equal(store.getState().messagesByChat[CONV_DM][0].deliveryState, "read");

  // Out-of-order lower watermark must not move backwards
  store.getState().applyReceiptUpdate({
    type: "delivered",
    conversationId: CONV_DM,
    userId: PEER,
    lastDeliveredSeq: 1,
    lastReadSeq: 0,
  }, ME);
  assert.equal(store.getState().messagesByChat[CONV_DM][0].deliveryState, "read");

  // Typing, presence, and clean reset
  store.getState().setTyping(CONV_DM, PEER, true);
  assert.deepEqual(store.getState().typingByChat[CONV_DM], [PEER]);
  store.getState().setPresence(PEER, "online");
  assert.equal(store.getState().presenceByUserId[PEER].status, "online");

  store.getState().resetRealtimeState();
  assert.deepEqual(store.getState().conversationsById, {});
  assert.deepEqual(store.getState().messagesByChat, {});
  assert.equal(store.getState().connectionStatus, "disconnected");
});

test("conversation previews cannot advance the reconnect cursor past loaded history", () => {
  const store = createChatStore();
  const chat = store.getState();
  chat.setConversations([{ id: CONV_GRP, type: "group", last_message_seq: 3 }]);
  chat.mergeMessages(CONV_GRP, [{ id: "m2", seq: 2, sender_id: PEER }]);
  chat.upsertConversation({ id: CONV_GRP, type: "group", last_message_seq: 4 });
  assert.equal(store.getState().maxSeqByChat[CONV_GRP], 2);
  assert.equal(store.getState().conversationsById[CONV_GRP].lastMessageSeq, 4);
});
