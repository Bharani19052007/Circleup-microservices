import { io as defaultIo } from "socket.io-client";
import { SERVICE_URLS, refreshAccessToken } from "../../services/http.js";
import { messagingService as defaultMessagingService } from "../../services/messagingService.js";
import { useAuthStore } from "../../store/authStore.js";
import { useChatStore } from "../../store/chatStore.js";

const DEFAULT_ACK_TIMEOUT_MS = 8000;
const TYPING_EMIT_COOLDOWN_MS = 1500;
const TYPING_IDLE_STOP_MS = 3000;

function generateUuid() {
  if (typeof globalThis?.crypto?.randomUUID === "function") {
    return globalThis.crypto.randomUUID();
  }
  return "xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx".replace(/[xy]/g, (c) => {
    const r = Math.floor(Math.random() * 16);
    const v = c === "x" ? r : (r & 0x3) | 0x8;
    return v.toString(16);
  });
}

/**
 * Centralized Socket.IO + REST messaging transport manager.
 * Guarantees single listener registration, token refresh recovery, reconnect gap sync,
 * and optimistic delivery/failure handling without duplicating Zustand entries.
 */
export function createMessagingTransport(deps = {}) {
  const ioClient = deps.ioClient ?? defaultIo;
  const restService = deps.restService ?? defaultMessagingService;
  const storeApi = deps.storeApi ?? useChatStore;
  const authStoreApi = deps.authStoreApi ?? useAuthStore;
  const refreshTokenFn = deps.refreshTokenFn ?? refreshAccessToken;
  const wsUrl = deps.wsUrl ?? SERVICE_URLS.messagingWs;
  const ackTimeoutMs = deps.ackTimeoutMs ?? DEFAULT_ACK_TIMEOUT_MS;
  const uuidFn = deps.uuidFn ?? generateUuid;

  let socket = null;
  let currentToken = null;
  let refreshPromise = null;
  let socketRefreshPromise = null;
  let authUnsubscribe = null;
  let windowListenersBound = false;
  let onOnlineHandler = null;
  let onOfflineHandler = null;

  const typingThrottleMap = new Map();
  const typingStopTimers = new Map();

  const getCurrentUserId = () => {
    const st = authStoreApi.getState();
    return st?.profile?.id || st?.user?.id || "";
  };

  const emitWithAck = (eventName, payload) => {
    return new Promise((resolve, reject) => {
      if (!socket || !socket.connected) {
        reject(new Error("Socket is disconnected"));
        return;
      }

      let settled = false;
      const timer = setTimeout(() => {
        if (!settled) {
          settled = true;
          reject(new Error(`Timeout waiting for ${eventName} acknowledgement`));
        }
      }, ackTimeoutMs);

      socket.emit(eventName, payload, (response) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        resolve(response);
      });
    });
  };

  const clearTypingTimers = () => {
    for (const timer of typingStopTimers.values()) {
      clearTimeout(timer);
    }
    typingStopTimers.clear();
    typingThrottleMap.clear();
  };

  const syncSocketToken = (newToken) => {
    if (!socket) return Promise.resolve(false);
    currentToken = newToken;
    socket.auth = { token: newToken };
    if (!socket.connected) {
      socket.connect();
      return Promise.resolve(true);
    }
    if (!socketRefreshPromise) {
      socketRefreshPromise = emitWithAck("auth:refresh", { token: newToken })
        .then((ackRes) => {
          if (ackRes?.ok) {
            storeApi.getState().setConnectionStatus("connected", null);
            return true;
          }
          socket?.disconnect();
          socket?.connect();
          return false;
        })
        .catch(() => {
          socket?.disconnect();
          socket?.connect();
          return false;
        })
        .finally(() => {
          socketRefreshPromise = null;
        });
    }
    return socketRefreshPromise;
  };

  const handleAuthRecovery = async () => {
    if (refreshPromise) return refreshPromise;
    refreshPromise = (async () => {
      try {
        storeApi.getState().setConnectionStatus("reconnecting", null);
        const newToken = await refreshTokenFn();
        if (!newToken) {
          throw new Error("Session expired");
        }
        await syncSocketToken(newToken);
        return newToken;
      } catch (err) {
        storeApi.getState().setConnectionStatus("auth_expired", err?.message || "Session expired");
        disconnect({ clearState: false });
        return null;
      } finally {
        refreshPromise = null;
      }
    })();
    return refreshPromise;
  };

  const emitAuthenticatedWithRecovery = async (eventName, payload) => {
    const res = await emitWithAck(eventName, payload);
    if (res?.ok === false && res?.error?.statusCode === 401) {
      const newToken = await handleAuthRecovery();
      if (newToken && socket?.connected) {
        return emitWithAck(eventName, payload);
      }
      const err = new Error("Session expired — please sign in again.");
      err.statusCode = 401;
      throw err;
    }
    return res;
  };

  function acknowledgeIncoming(cid, msg, myId) {
    const senderId = String(msg.senderId || msg.sender_id || "").toLowerCase();
    if (!senderId || senderId === String(myId).toLowerCase() || typeof msg.seq !== "number") return;
    const payload = { conversationId: cid, upToSeq: msg.seq };
    void emitWithAck("message:delivered", payload).catch(() => {});
    if (storeApi.getState().activeConversationId === cid &&
        (typeof document === "undefined" || document.visibilityState === "visible")) {
      void emitWithAck("message:read", payload).catch(() => {});
    }
  }

  const syncAfterConnect = async () => {
    const state = storeApi.getState();
    const activeCid = state.activeConversationId;
    const myId = getCurrentUserId();

    try {
      if (activeCid) {
        const joinRes = await emitAuthenticatedWithRecovery("conversation:join", { conversationId: activeCid });
        if (joinRes?.ok && Array.isArray(joinRes.data?.onlineUserIds)) {
          storeApi.getState().setUsersOnline(joinRes.data.onlineUserIds);
        }
      }

      const loadedIds = new Set(Object.keys(state.messagesByChat || {}));
      if (activeCid) {
        loadedIds.add(activeCid);
      }

      const cursors = [...loadedIds].map((cid) => ({
        conversationId: cid,
        afterSeq: state.maxSeqByChat[cid] ?? 0,
      }));

      if (cursors.length > 0) {
        const syncRes = await emitAuthenticatedWithRecovery("conversation:sync", { cursors });
        if (syncRes?.ok && Array.isArray(syncRes.data?.synced)) {
          for (const entry of syncRes.data.synced) {
            if (Array.isArray(entry.messages) && entry.messages.length > 0) {
              storeApi.getState().mergeMessages(entry.conversationId, entry.messages, {
                currentUserId: myId,
              });
              const incoming = entry.messages.filter((m) =>
                (m.senderId || m.sender_id) !== myId && typeof m.seq === "number");
              if (incoming.length) {
                const latest = incoming.reduce((a, b) => a.seq > b.seq ? a : b);
                acknowledgeIncoming(entry.conversationId, latest, myId);
              }
            }
          }
        }
      }
    } catch {
      // Best-effort sync on reconnect; errors surface individually if persistent
    }
  };

  const attachSocketListeners = (sock) => {
    sock.on("connect", () => {
      storeApi.getState().setConnectionStatus("connected", null);
      void syncAfterConnect();
    });

    sock.on("disconnect", (reason) => {
      const status = reason === "io client disconnect" ? "disconnected" : "reconnecting";
      storeApi.getState().setConnectionStatus(status, null);
    });

    sock.on("connect_error", (err) => {
      const code = err?.data?.code;
      const statusCode = err?.data?.statusCode;
      if (statusCode === 401 || code === "TOKEN_EXPIRED" || code === "INVALID_TOKEN") {
        void handleAuthRecovery();
        return;
      }
      if (statusCode === 403 || code === "ACCOUNT_INACTIVE") {
        storeApi.getState().setConnectionStatus("auth_expired", err?.message || "Account inactive");
        disconnect({ clearState: false });
        return;
      }
      storeApi.getState().setConnectionStatus("reconnecting", err?.message || "Connection error");
    });

    sock.on("auth:expired", () => {
      void handleAuthRecovery();
    });

    sock.on("message:ack", (payload) => {
      if (!payload?.message) return;
      const cid = payload.message.conversationId || payload.message.conversation_id;
      storeApi.getState().upsertMessage(cid, { ...payload.message, deliveryState: "sent" }, getCurrentUserId());
    });

    sock.on("message:new", (payload) => {
      const msg = payload?.message;
      if (!msg) return;
      const cid = payload.conversationId || msg.conversationId || msg.conversation_id;
      const myId = getCurrentUserId();
      storeApi.getState().upsertMessage(cid, msg, myId);

      acknowledgeIncoming(cid, msg, myId);
    });

    sock.on("message:error", (payload) => {
      if (payload?.conversationId && payload?.clientMsgId) {
        storeApi.getState().markMessageFailed(
          payload.conversationId,
          payload.clientMsgId,
          payload.message || "Message delivery failed"
        );
      }
    });

    sock.on("receipt:updated", (payload) => {
      storeApi.getState().applyReceiptUpdate(payload, getCurrentUserId());
    });

    sock.on("typing:update", (payload) => {
      if (payload?.conversationId && payload?.userId) {
        if (String(payload.userId).toLowerCase() === String(getCurrentUserId()).toLowerCase()) {
          return;
        }
        storeApi.getState().setTyping(payload.conversationId, payload.userId, Boolean(payload.isTyping));
      }
    });

    sock.on("presence:online", (payload) => {
      if (payload?.userId) {
        storeApi.getState().setPresence(payload.userId, "online", payload.lastSeenAt ?? null);
      }
    });

    sock.on("presence:offline", (payload) => {
      if (payload?.userId) {
        storeApi.getState().setPresence(payload.userId, "offline", payload.lastSeenAt ?? null);
      }
    });

    sock.on("presence:update", (payload) => {
      if (payload?.userId) {
        storeApi.getState().setPresence(payload.userId, payload.status, payload.lastSeenAt ?? null);
      }
    });
  };

  function connect(token = authStoreApi.getState().accessToken) {
    if (!token) {
      return null;
    }

    if (socket) {
      if (currentToken !== token) {
        void syncSocketToken(token);
      }
      return socket;
    }

    currentToken = token;
    storeApi.getState().setConnectionStatus("connecting", null);

    socket = ioClient(wsUrl, {
      transports: ["websocket", "polling"],
      auth: { token },
      reconnection: true,
      reconnectionAttempts: Infinity,
      reconnectionDelay: 1000,
      reconnectionDelayMax: 10000,
      timeout: 10000,
    });

    attachSocketListeners(socket);
    return socket;
  }

  function disconnect({ clearState = false } = {}) {
    clearTypingTimers();
    currentToken = null;
    if (socket) {
      socket.removeAllListeners();
      socket.disconnect();
      socket = null;
    }
    storeApi.getState().setConnectionStatus("disconnected", null);
    if (clearState) {
      storeApi.getState().resetRealtimeState();
    }
  }

  function initAuthSubscription() {
    if (!authUnsubscribe) {
      const initialToken = authStoreApi.getState().accessToken;
      if (initialToken) {
        connect(initialToken);
      }

      authUnsubscribe = authStoreApi.subscribe((state, prevState) => {
        const nextToken = state.accessToken;
        const prevToken = prevState?.accessToken;
        if (nextToken === prevToken) return;

        if (!nextToken) {
          disconnect({ clearState: true });
          return;
        }
        connect(nextToken);
      });
    }

    if (!windowListenersBound && typeof globalThis?.addEventListener === "function") {
      windowListenersBound = true;
      onOnlineHandler = () => {
        const token = authStoreApi.getState().accessToken;
        if (!token) return;
        if (!socket) {
          connect(token);
        } else if (!socket.connected) {
          socket.connect();
        }
      };
      onOfflineHandler = () => {
        storeApi.getState().setConnectionStatus("disconnected", "Browser is offline");
      };
      globalThis.addEventListener("online", onOnlineHandler);
      globalThis.addEventListener("offline", onOfflineHandler);
    }

    return () => {
      if (authUnsubscribe) {
        authUnsubscribe();
        authUnsubscribe = null;
      }
      if (windowListenersBound && typeof globalThis?.removeEventListener === "function") {
        globalThis.removeEventListener("online", onOnlineHandler);
        globalThis.removeEventListener("offline", onOfflineHandler);
        windowListenersBound = false;
      }
    };
  }

  async function loadConversations() {
    const res = await restService.listConversations({ limit: 100 });
    storeApi.getState().setConversations(res.conversations);
    return res.conversations;
  }

  async function ensureGroupConversation(groupId, meta = {}) {
    const existingId = storeApi.getState().groupIdToConversationId[String(groupId).toLowerCase()];
    if (existingId) {
      return storeApi.getState().conversationsById[existingId];
    }
    const conv = await restService.createOrGetGroupConversation(groupId, meta);
    storeApi.getState().upsertConversation(conv);
    return conv;
  }

  async function openDirectConversation(recipientUserId) {
    const conv = await restService.createOrGetDirectConversation(recipientUserId);
    storeApi.getState().upsertConversation(conv);
    return conv;
  }

  async function openConversation(conversationId) {
    const myId = getCurrentUserId();
    storeApi.getState().setActiveConversationId(conversationId);

    const [history, watermarks] = await Promise.all([
      restService.listMessages(conversationId, { limit: 50 }),
      restService.getReadWatermarks(conversationId).catch(() => []),
    ]);

    storeApi.getState().setWatermarks(conversationId, watermarks, myId);
    storeApi.getState().mergeMessages(conversationId, history.messages, {
      currentUserId: myId,
      hasMore: history.hasMore,
      nextCursorSeq: history.nextCursorSeq,
    });

    if (socket?.connected) {
      try {
        const joinRes = await emitAuthenticatedWithRecovery("conversation:join", { conversationId });
        if (joinRes?.ok && Array.isArray(joinRes.data?.onlineUserIds)) {
          storeApi.getState().setUsersOnline(joinRes.data.onlineUserIds);
        }
      } catch {
        // Reconnect handler will join automatically
      }

      const maxSeq = storeApi.getState().maxSeqByChat[String(conversationId).toLowerCase()] ?? 0;
      if (maxSeq > 0) {
        void emitAuthenticatedWithRecovery("message:read", { conversationId, upToSeq: maxSeq }).catch(() => {});
      }
    }

    return history;
  }

  async function loadOlderMessages(conversationId) {
    const cid = String(conversationId).toLowerCase();
    const oldestSeq = storeApi.getState().oldestSeqByChat[cid];
    if (!oldestSeq) return { messages: [], hasMore: false };
    const page = await restService.listMessages(cid, { beforeSeq: oldestSeq, limit: 50 });
    storeApi.getState().mergeMessages(cid, page.messages, {
      currentUserId: getCurrentUserId(),
      hasMore: page.hasMore,
      nextCursorSeq: page.nextCursorSeq,
    });
    return page;
  }

  async function sendMessage(conversationId, { text = "", type = "text", mediaId = null, mediaAttachment = null, locationAttachment = null, replyToMessageId = null, clientMsgId = null } = {}) {
    const cid = String(conversationId).toLowerCase();
    const myId = getCurrentUserId();
    const resolvedClientMsgId = clientMsgId || uuidFn();
    const cleanText = typeof text === "string" ? text.trim() : "";

    const resolvedType = mediaId || mediaAttachment
      ? "media"
      : locationAttachment
      ? "location"
      : type;

    if (clientMsgId) {
      storeApi.getState().markMessageRetrying(cid, resolvedClientMsgId);
    } else {
      storeApi.getState().addOptimisticMessage(cid, {
        id: resolvedClientMsgId,
        clientMsgId: resolvedClientMsgId,
        conversationId: cid,
        senderId: myId,
        type: resolvedType,
        body: cleanText || null,
        mediaId,
        mediaMetadata: mediaAttachment,
        locationPayload: locationAttachment,
        replyToMessageId,
      });
    }

    stopTyping(cid);

    const payload = {
      conversationId: cid,
      clientMsgId: resolvedClientMsgId,
      type: resolvedType,
      ...(cleanText ? { body: cleanText } : {}),
      ...(mediaId ? { mediaId } : {}),
      ...(mediaAttachment ? { mediaMetadata: mediaAttachment } : {}),
      ...(locationAttachment ? { locationPayload: locationAttachment } : {}),
      ...(replyToMessageId ? { replyToMessageId } : {}),
    };

    try {
      if (socket?.connected) {
        const res = await emitAuthenticatedWithRecovery("message:send", payload);
        if (res?.ok && res.data) {
          storeApi.getState().upsertMessage(cid, { ...res.data, deliveryState: "sent" }, myId);
          return res.data;
        }
        throw new Error(res?.error?.message || "Failed to send message");
      }

      if (typeof globalThis?.navigator !== "undefined" && globalThis.navigator.onLine === false) {
        throw new Error("Offline — message queued locally. Tap Retry once online.");
      }

      // Fallback to REST when WebSocket is temporarily unavailable
      const restRes = await restService.sendMessage(cid, payload);
      storeApi.getState().upsertMessage(cid, { ...restRes.message, deliveryState: "sent" }, myId);
      return restRes.message;
    } catch (err) {
      storeApi.getState().markMessageFailed(cid, resolvedClientMsgId, err?.message || "Failed to send message");
      throw err;
    }
  }

  function retryMessage(conversationId, clientMsgId) {
    const cid = String(conversationId).toLowerCase();
    const list = storeApi.getState().messagesByChat[cid] || [];
    const failed = list.find((m) => m.clientMsgId === clientMsgId && m.deliveryState === "failed");
    if (!failed) return Promise.resolve(null);

    return sendMessage(cid, {
      clientMsgId: failed.clientMsgId,
      text: failed.text,
      type: failed.kind,
      mediaId: failed.mediaId,
      mediaAttachment: failed.mediaAttachment,
      locationAttachment: failed.locationAttachment,
      replyToMessageId: failed.replyToMessageId,
    });
  }

  function discardFailedMessage(conversationId, clientMsgId) {
    storeApi.getState().removeOptimisticMessage(conversationId, clientMsgId);
  }

  function startTyping(conversationId) {
    if (!socket?.connected || !conversationId) return;
    const cid = String(conversationId).toLowerCase();
    const now = Date.now();
    const lastSent = typingThrottleMap.get(cid) || 0;

    if (now - lastSent >= TYPING_EMIT_COOLDOWN_MS) {
      typingThrottleMap.set(cid, now);
      socket.emit("typing:start", { conversationId: cid });
    }

    if (typingStopTimers.has(cid)) {
      clearTimeout(typingStopTimers.get(cid));
    }
    const timer = setTimeout(() => {
      stopTyping(cid);
    }, TYPING_IDLE_STOP_MS);
    if (typeof timer.unref === "function") {
      timer.unref();
    }
    typingStopTimers.set(cid, timer);
  }

  function stopTyping(conversationId) {
    if (!conversationId) return;
    const cid = String(conversationId).toLowerCase();
    if (typingStopTimers.has(cid)) {
      clearTimeout(typingStopTimers.get(cid));
      typingStopTimers.delete(cid);
    }
    typingThrottleMap.delete(cid);
    if (socket?.connected) {
      socket.emit("typing:stop", { conversationId: cid });
    }
  }

  function leaveConversation(conversationId) {
    if (!conversationId) return;
    const cid = String(conversationId).toLowerCase();
    stopTyping(cid);
    if (storeApi.getState().activeConversationId === cid) {
      storeApi.getState().setActiveConversationId(null);
    }
    if (socket?.connected) {
      socket.emit("conversation:leave", { conversationId: cid });
    }
  }

  async function markConversationRead(conversationId, upToSeq) {
    if (!conversationId || !upToSeq) return;
    if (socket?.connected) {
      await emitWithAck("message:read", { conversationId, upToSeq });
    }
  }

  return {
    connect,
    disconnect,
    initAuthSubscription,
    loadConversations,
    ensureGroupConversation,
    openDirectConversation,
    openConversation,
    loadOlderMessages,
    sendMessage,
    retryMessage,
    discardFailedMessage,
    startTyping,
    stopTyping,
    leaveConversation,
    markConversationRead,
    getSocket: () => socket,
  };
}

export const chatTransport = createMessagingTransport();
