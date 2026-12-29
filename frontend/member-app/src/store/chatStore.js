import { create } from "zustand";

function normalizeId(value) {
  return typeof value === "string" ? value.trim().toLowerCase() : "";
}

/**
 * Normalize backend or optimistic message payloads into a consistent UI shape.
 */
export function normalizeMessageRecord(raw, currentUserId = "") {
  const senderId = normalizeId(raw?.senderId ?? raw?.sender_id ?? "");
  const me = normalizeId(currentUserId);
  const seq = raw?.seq !== undefined && raw?.seq !== null && Number.isFinite(Number(raw.seq))
    ? Number(raw.seq)
    : null;
  const clientMsgId = raw?.clientMsgId ?? raw?.client_msg_id ?? null;
  const id = raw?.id ?? clientMsgId;
  const deletedAt = raw?.deletedAt ?? raw?.deleted_at ?? null;
  const isOwn = raw?.isOwn !== undefined ? Boolean(raw.isOwn) : Boolean(me && senderId === me);

  let deliveryState = raw?.deliveryState;
  if (!deliveryState) {
    deliveryState = seq !== null ? "sent" : "sending";
  }

  const senderLabel = isOwn
    ? "You"
    : raw?.senderName || (senderId ? `Member ${senderId.slice(0, 6)}` : "Member");

  return {
    id,
    clientMsgId,
    conversationId: normalizeId(raw?.conversationId ?? raw?.conversation_id ?? ""),
    seq,
    senderId,
    senderName: senderLabel,
    kind: raw?.type ?? raw?.kind ?? "text",
    text: deletedAt ? "Message deleted" : (raw?.body ?? raw?.text ?? ""),
    mediaId: raw?.mediaId ?? raw?.media_id ?? null,
    mediaAttachment: raw?.mediaMetadata ?? raw?.media_metadata ?? raw?.mediaAttachment ?? null,
    locationAttachment: raw?.locationPayload ?? raw?.location_payload ?? raw?.locationAttachment ?? null,
    replyToMessageId: raw?.replyToMessageId ?? raw?.reply_to_message_id ?? null,
    editedAt: raw?.editedAt ?? raw?.edited_at ?? null,
    deletedAt,
    createdAt: raw?.createdAt ?? raw?.created_at ?? new Date().toISOString(),
    isOwn,
    deliveryState,
    failureReason: raw?.failureReason ?? null,
  };
}

function sortConversationMessages(list) {
  return list.slice().sort((a, b) => {
    const aHasSeq = typeof a.seq === "number";
    const bHasSeq = typeof b.seq === "number";
    if (aHasSeq && bHasSeq) {
      return a.seq - b.seq;
    }
    if (aHasSeq !== bHasSeq) {
      return aHasSeq ? -1 : 1;
    }
    return new Date(a.createdAt).getTime() - new Date(b.createdAt).getTime();
  });
}

function computePeerWatermarks(watermarks = [], currentUserId = "") {
  const me = normalizeId(currentUserId);
  let peerDeliveredSeq = 0;
  let peerReadSeq = 0;
  for (const w of watermarks) {
    const uid = normalizeId(w?.userId ?? w?.user_id ?? "");
    if (!uid || uid === me) continue;
    peerDeliveredSeq = Math.max(peerDeliveredSeq, Number(w?.lastDeliveredSeq ?? w?.last_delivered_seq ?? 0));
    peerReadSeq = Math.max(peerReadSeq, Number(w?.lastReadSeq ?? w?.last_read_seq ?? 0));
  }
  return { peerDeliveredSeq, peerReadSeq };
}

export function deriveOwnDeliveryState(msg, watermarks = { peerDeliveredSeq: 0, peerReadSeq: 0 }) {
  if (!msg?.isOwn) return msg?.deliveryState;
  if (msg.deliveryState === "sending" || msg.deliveryState === "failed" || msg.deliveryState === "synced_attachment") {
    return msg.deliveryState;
  }
  if (typeof msg.seq === "number") {
    if (msg.seq <= (watermarks.peerReadSeq || 0)) return "read";
    if (msg.seq <= (watermarks.peerDeliveredSeq || 0)) return "delivered";
    return "sent";
  }
  return msg.deliveryState || "sent";
}

function upsertMessageIntoList(existingList, incoming, watermarks) {
  const idx = existingList.findIndex((m) =>
    (incoming.clientMsgId && m.clientMsgId && m.clientMsgId === incoming.clientMsgId) ||
    (incoming.id && m.id && m.id === incoming.id) ||
    (typeof incoming.seq === "number" && typeof m.seq === "number" && m.seq === incoming.seq)
  );

  let nextList;
  if (idx === -1) {
    const withState = {
      ...incoming,
      deliveryState: deriveOwnDeliveryState(incoming, watermarks),
    };
    nextList = [...existingList, withState];
  } else {
    const prev = existingList[idx];
    const merged = {
      ...prev,
      ...incoming,
      id: incoming.id || prev.id,
      clientMsgId: incoming.clientMsgId || prev.clientMsgId,
      seq: typeof incoming.seq === "number" ? incoming.seq : prev.seq,
      failureReason: incoming.deliveryState === "failed" ? incoming.failureReason : null,
    };
    merged.deliveryState = deriveOwnDeliveryState(merged, watermarks);
    nextList = existingList.slice();
    nextList[idx] = merged;
  }

  return sortConversationMessages(nextList);
}

function normalizeConversationRecord(raw) {
  const id = normalizeId(raw?.id);
  const groupId = raw?.group_id ? normalizeId(raw.group_id) : (raw?.groupId ? normalizeId(raw.groupId) : null);
  return {
    id,
    kind: raw?.type === "group" || groupId ? "group" : "direct",
    groupId,
    directPairKey: raw?.direct_pair_key ?? raw?.directPairKey ?? null,
    title: raw?.title ?? null,
    avatarUrl: raw?.avatar_url ?? raw?.avatarUrl ?? null,
    participantRole: raw?.participant_role ?? raw?.participantRole ?? null,
    unreadCount: Number(raw?.unread_count ?? raw?.unreadCount ?? 0),
    lastDeliveredSeq: Number(raw?.last_delivered_seq ?? raw?.lastDeliveredSeq ?? 0),
    lastReadSeq: Number(raw?.last_read_seq ?? raw?.lastReadSeq ?? 0),
    lastMessageSeq: Number(raw?.last_message_seq ?? raw?.lastMessageSeq ?? 0),
    lastMessagePreview: raw?.last_message_preview ?? raw?.lastMessagePreview ?? null,
    lastMessageAt: raw?.last_message_at ?? raw?.lastMessageAt ?? null,
    pinnedAt: raw?.pinned_at ?? raw?.pinnedAt ?? null,
    archivedAt: raw?.archived_at ?? raw?.archivedAt ?? null,
    mutedUntil: raw?.muted_until ?? raw?.mutedUntil ?? null,
    updatedAt: raw?.updated_at ?? raw?.updatedAt ?? raw?.created_at ?? null,
  };
}

function createInitialRealtimeState() {
  return {
    conversationsById: {},
    groupIdToConversationId: {},
    messagesByChat: {},
    maxSeqByChat: {},
    hasMoreByChat: {},
    oldestSeqByChat: {},
    watermarksByChat: {},
    typingByChat: {},
    presenceByUserId: {},
    activeConversationId: null,
    connectionStatus: "disconnected",
    connectionError: null,
  };
}

/**
 * Factory creating the Zustand chat store (exported for isolated tests and singleton store).
 */
export function createChatStore() {
  return create((set) => ({
    ...createInitialRealtimeState(),
    filterTab: "all", // all | unread | groups | direct | archived
    searchQuery: "",

    setFilterTab: (filterTab) => set({ filterTab }),
    setSearchQuery: (searchQuery) => set({ searchQuery }),

    setConnectionStatus: (connectionStatus, connectionError = null) =>
      set({ connectionStatus, connectionError }),

    setActiveConversationId: (conversationId) =>
      set({ activeConversationId: conversationId ? normalizeId(conversationId) : null }),

    setConversations: (rawConversations = []) =>
      set((prev) => {
        const conversationsById = { ...prev.conversationsById };
        const groupIdToConversationId = { ...prev.groupIdToConversationId };
        const maxSeqByChat = { ...prev.maxSeqByChat };

        for (const raw of rawConversations) {
          const conv = normalizeConversationRecord(raw);
          if (!conv.id) continue;
          conversationsById[conv.id] = {
            ...conversationsById[conv.id],
            ...conv,
          };
          if (conv.groupId) {
            groupIdToConversationId[conv.groupId] = conv.id;
          }
          if (conv.lastMessageSeq > (maxSeqByChat[conv.id] ?? 0)) {
            maxSeqByChat[conv.id] = conv.lastMessageSeq;
          }
        }

        return { conversationsById, groupIdToConversationId, maxSeqByChat };
      }),

    upsertConversation: (rawConversation) =>
      set((prev) => {
        const conv = normalizeConversationRecord(rawConversation);
        if (!conv.id) return prev;
        const conversationsById = {
          ...prev.conversationsById,
          [conv.id]: {
            ...prev.conversationsById[conv.id],
            ...conv,
          },
        };
        const groupIdToConversationId = conv.groupId
          ? { ...prev.groupIdToConversationId, [conv.groupId]: conv.id }
          : prev.groupIdToConversationId;
        const prevMax = prev.maxSeqByChat[conv.id] ?? 0;
        const maxSeqByChat = conv.lastMessageSeq > prevMax
          ? { ...prev.maxSeqByChat, [conv.id]: conv.lastMessageSeq }
          : prev.maxSeqByChat;

        return { conversationsById, groupIdToConversationId, maxSeqByChat };
      }),

    applyConversationStatePatch: (conversationId, statePatch) =>
      set((prev) => {
        const cid = normalizeId(conversationId);
        const existing = prev.conversationsById[cid];
        if (!existing) return prev;
        return {
          conversationsById: {
            ...prev.conversationsById,
            [cid]: {
              ...existing,
              pinnedAt: statePatch?.pinned_at !== undefined ? statePatch.pinned_at : existing.pinnedAt,
              archivedAt: statePatch?.archived_at !== undefined ? statePatch.archived_at : existing.archivedAt,
              unreadCount: statePatch?.unread_count !== undefined ? Number(statePatch.unread_count) : existing.unreadCount,
            },
          },
        };
      }),

    mergeMessages: (conversationId, rawMessages = [], { currentUserId = "", hasMore = null, nextCursorSeq = null, replacePage = false } = {}) =>
      set((prev) => {
        const cid = normalizeId(conversationId);
        const watermarks = prev.watermarksByChat[cid] || { peerDeliveredSeq: 0, peerReadSeq: 0 };
        let list = replacePage ? [] : (prev.messagesByChat[cid] || []);
        let maxSeq = prev.maxSeqByChat[cid] ?? 0;

        for (const raw of rawMessages) {
          const norm = normalizeMessageRecord({ ...raw, conversationId: cid }, currentUserId);
          list = upsertMessageIntoList(list, norm, watermarks);
          if (typeof norm.seq === "number" && norm.seq > maxSeq) {
            maxSeq = norm.seq;
          }
        }

        const persisted = list.filter((m) => typeof m.seq === "number");
        const oldestSeq = persisted.length ? persisted[0].seq : (prev.oldestSeqByChat[cid] ?? null);

        const nextHasMore = hasMore !== null
          ? Boolean(hasMore)
          : (prev.hasMoreByChat[cid] ?? false);

        const nextOldest = nextCursorSeq !== null
          ? nextCursorSeq
          : oldestSeq;

        return {
          messagesByChat: { ...prev.messagesByChat, [cid]: list },
          maxSeqByChat: { ...prev.maxSeqByChat, [cid]: maxSeq },
          hasMoreByChat: { ...prev.hasMoreByChat, [cid]: nextHasMore },
          oldestSeqByChat: { ...prev.oldestSeqByChat, [cid]: nextOldest },
        };
      }),

    upsertMessage: (conversationId, rawMessage, currentUserId = "") =>
      set((prev) => {
        const cid = normalizeId(conversationId || rawMessage?.conversationId || rawMessage?.conversation_id);
        if (!cid) return prev;
        const watermarks = prev.watermarksByChat[cid] || { peerDeliveredSeq: 0, peerReadSeq: 0 };
        const norm = normalizeMessageRecord({ ...rawMessage, conversationId: cid }, currentUserId);
        const existing = prev.messagesByChat[cid] || [];
        const nextList = upsertMessageIntoList(existing, norm, watermarks);

        const prevMax = prev.maxSeqByChat[cid] ?? 0;
        const nextMax = typeof norm.seq === "number" && norm.seq > prevMax ? norm.seq : prevMax;

        let conversationsById = prev.conversationsById;
        const conv = prev.conversationsById[cid];
        if (conv && typeof norm.seq === "number" && norm.seq >= (conv.lastMessageSeq || 0)) {
          const isIncomingUnread = !norm.isOwn && prev.activeConversationId !== cid && norm.seq > prevMax;
          conversationsById = {
            ...prev.conversationsById,
            [cid]: {
              ...conv,
              lastMessageSeq: norm.seq,
              lastMessagePreview: norm.deletedAt ? "Message deleted" : (norm.text || "Attachment").slice(0, 160),
              lastMessageAt: norm.createdAt,
              updatedAt: norm.createdAt,
              unreadCount: isIncomingUnread ? (conv.unreadCount || 0) + 1 : conv.unreadCount,
            },
          };
        }

        return {
          conversationsById,
          messagesByChat: { ...prev.messagesByChat, [cid]: nextList },
          maxSeqByChat: { ...prev.maxSeqByChat, [cid]: nextMax },
        };
      }),

    addOptimisticMessage: (conversationId, optimisticMessage) =>
      set((prev) => {
        const cid = normalizeId(conversationId);
        const watermarks = prev.watermarksByChat[cid] || { peerDeliveredSeq: 0, peerReadSeq: 0 };
        const norm = normalizeMessageRecord(
          { ...optimisticMessage, conversationId: cid, seq: null, deliveryState: "sending", isOwn: true },
          optimisticMessage.senderId
        );
        const nextList = upsertMessageIntoList(prev.messagesByChat[cid] || [], norm, watermarks);
        return {
          messagesByChat: { ...prev.messagesByChat, [cid]: nextList },
        };
      }),

    markMessageFailed: (conversationId, clientMsgId, failureReason = "Failed to send message") =>
      set((prev) => {
        const cid = normalizeId(conversationId);
        const existing = prev.messagesByChat[cid] || [];
        const nextList = existing.map((m) =>
          m.clientMsgId === clientMsgId && m.seq === null
            ? { ...m, deliveryState: "failed", failureReason }
            : m
        );
        return { messagesByChat: { ...prev.messagesByChat, [cid]: nextList } };
      }),

    markMessageRetrying: (conversationId, clientMsgId) =>
      set((prev) => {
        const cid = normalizeId(conversationId);
        const existing = prev.messagesByChat[cid] || [];
        const nextList = existing.map((m) =>
          m.clientMsgId === clientMsgId && m.seq === null
            ? { ...m, deliveryState: "sending", failureReason: null }
            : m
        );
        return { messagesByChat: { ...prev.messagesByChat, [cid]: nextList } };
      }),

    removeOptimisticMessage: (conversationId, clientMsgId) =>
      set((prev) => {
        const cid = normalizeId(conversationId);
        const existing = prev.messagesByChat[cid] || [];
        const nextList = existing.filter((m) => !(m.clientMsgId === clientMsgId && m.seq === null));
        return { messagesByChat: { ...prev.messagesByChat, [cid]: nextList } };
      }),

    setWatermarks: (conversationId, watermarks = [], currentUserId = "") =>
      set((prev) => {
        const cid = normalizeId(conversationId);
        const computed = computePeerWatermarks(watermarks, currentUserId);
        const currentWm = prev.watermarksByChat[cid] || { peerDeliveredSeq: 0, peerReadSeq: 0 };
        const mergedWm = {
          peerDeliveredSeq: Math.max(currentWm.peerDeliveredSeq, computed.peerDeliveredSeq),
          peerReadSeq: Math.max(currentWm.peerReadSeq, computed.peerReadSeq),
        };
        const list = (prev.messagesByChat[cid] || []).map((m) => ({
          ...m,
          deliveryState: deriveOwnDeliveryState(m, mergedWm),
        }));
        return {
          watermarksByChat: { ...prev.watermarksByChat, [cid]: mergedWm },
          messagesByChat: { ...prev.messagesByChat, [cid]: list },
        };
      }),

    applyReceiptUpdate: (event, currentUserId = "") =>
      set((prev) => {
        const cid = normalizeId(event?.conversationId ?? event?.conversation_id);
        if (!cid) return prev;
        const actorId = normalizeId(event?.userId ?? event?.user_id);
        const me = normalizeId(currentUserId);

        if (actorId && actorId === me) {
          const conv = prev.conversationsById[cid];
          if (!conv) return prev;
          return {
            conversationsById: {
              ...prev.conversationsById,
              [cid]: {
                ...conv,
                lastDeliveredSeq: Math.max(conv.lastDeliveredSeq || 0, Number(event?.lastDeliveredSeq || 0)),
                lastReadSeq: Math.max(conv.lastReadSeq || 0, Number(event?.lastReadSeq || 0)),
                unreadCount: event?.unreadCount !== undefined ? Number(event.unreadCount) : conv.unreadCount,
              },
            },
          };
        }

        const prevWm = prev.watermarksByChat[cid] || { peerDeliveredSeq: 0, peerReadSeq: 0 };
        const nextWm = {
          peerDeliveredSeq: Math.max(prevWm.peerDeliveredSeq, Number(event?.lastDeliveredSeq || 0)),
          peerReadSeq: Math.max(prevWm.peerReadSeq, Number(event?.lastReadSeq || 0)),
        };

        const nextList = (prev.messagesByChat[cid] || []).map((m) => ({
          ...m,
          deliveryState: deriveOwnDeliveryState(m, nextWm),
        }));

        return {
          watermarksByChat: { ...prev.watermarksByChat, [cid]: nextWm },
          messagesByChat: { ...prev.messagesByChat, [cid]: nextList },
        };
      }),

    setTyping: (conversationId, userId, isTyping) =>
      set((prev) => {
        const cid = normalizeId(conversationId);
        const uid = normalizeId(userId);
        if (!cid || !uid) return prev;
        const current = new Set(prev.typingByChat[cid] || []);
        if (isTyping) {
          current.add(uid);
        } else {
          current.delete(uid);
        }
        return {
          typingByChat: { ...prev.typingByChat, [cid]: [...current] },
        };
      }),

    setPresence: (userId, status, lastSeenAt = null) =>
      set((prev) => {
        const uid = normalizeId(userId);
        if (!uid) return prev;
        return {
          presenceByUserId: {
            ...prev.presenceByUserId,
            [uid]: {
              status: status === "online" ? "online" : "offline",
              lastSeenAt: lastSeenAt ?? prev.presenceByUserId[uid]?.lastSeenAt ?? null,
            },
          },
        };
      }),

    setUsersOnline: (userIds = []) =>
      set((prev) => {
        const nextPresence = { ...prev.presenceByUserId };
        for (const rawId of userIds) {
          const uid = normalizeId(rawId);
          if (!uid) continue;
          nextPresence[uid] = {
            status: "online",
            lastSeenAt: nextPresence[uid]?.lastSeenAt ?? null,
          };
        }
        return { presenceByUserId: nextPresence };
      }),

    resetRealtimeState: () => set({ ...createInitialRealtimeState() }),
  }));
}

export const useChatStore = createChatStore();
