import { useEffect, useMemo, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { AnimatePresence, motion } from "framer-motion";
import { CreditCard, Image as ImageIcon, Link2, MapPin, ReceiptIndianRupee, ShieldCheck, UsersRound, X } from "lucide-react";

import { AppShellLayout } from "../layouts/AppShellLayout";
import { useAuthSession } from "../hooks/useAuthSession";
import { useUiStore } from "../store/uiStore";
import { useChatStore } from "../store/chatStore";
import { groupService } from "../services/groupService";
import { mediaService } from "../services/mediaService";
import { locationService } from "../services/locationService";
import { messagingService } from "../services/messagingService";
import { extractApiError } from "../lib/utils";

import { CircleUpLogo } from "../components/CircleUpLogo";
import { Button } from "../components/Button";
import { EmptyState } from "../components/EmptyState";
import { ChatSidebar } from "../features/chats/components/ChatSidebar";
import { ChatWindow } from "../features/chats/components/ChatWindow";
import { chatTransport } from "../features/chats/chatTransport";
import { CreateGroupModal } from "../features/groups/components/CreateGroupModal";
import { JoinByLinkModal } from "../features/groups/components/JoinByLinkModal";
import { NewPreviewChatModal } from "../features/groups/components/NewPreviewChatModal";
import { GroupInfoDrawer } from "../features/groups/components/GroupInfoDrawer";
import { InvitationsView } from "../features/groups/components/InvitationsView";
import { GroupMediaDrawer } from "../features/media/components/GroupMediaDrawer";
import { MediaLightbox } from "../features/media/components/MediaLightbox";
import { LocationDrawer } from "../features/location/components/LocationDrawer";
import { ShareLocationModal } from "../features/location/components/ShareLocationModal";
import { CreatePinModal } from "../features/location/components/CreatePinModal";
import { GroupExpensesDrawer } from "../features/expenses/components/GroupExpensesDrawer";
import { AddExpenseModal } from "../features/expenses/components/AddExpenseModal";
import { expenseService } from "../services/expenseService";
import { formatExpenseCardPreview, isCardId } from "../features/expenses/utils/splitMath";
import { GroupPaymentsDrawer } from "../features/payments/components/GroupPaymentsDrawer";
import { PaymentRequestModal } from "../features/payments/components/PaymentRequestModal";
import { formatPaymentCardPreview } from "../features/payments/utils/paymentFormat";
import { ProfileView } from "../features/profile/components/ProfileView";
import { SettingsView } from "../features/settings/components/SettingsView";
import { NotificationCenter } from "../features/notifications/NotificationCenter";
import { destination } from "../features/notifications/destination";

function getDirectPeerId(directPairKey, currentUserId) {
  if (!directPairKey || typeof directPairKey !== "string") return "";
  const parts = directPairKey.split(":");
  if (parts.length !== 2) return "";
  const me = String(currentUserId || "").toLowerCase();
  return parts[0].toLowerCase() === me ? parts[1].toLowerCase() : parts[0].toLowerCase();
}

export function WorkspacePage() {
  const queryClient = useQueryClient();
  const { user, profile } = useAuthSession();
  const [unread, setUnread] = useState(0);
  const [focus, setFocus] = useState(null);

  const activeRailTab = useUiStore((s) => s.activeRailTab);
  const setActiveRailTab = useUiStore((s) => s.setActiveRailTab);
  const activeChatId = useUiStore((s) => s.activeChatId);
  const setActiveChatId = useUiStore((s) => s.setActiveChatId);
  const drawerTab = useUiStore((s) => s.drawerTab);
  const setDrawerTab = useUiStore((s) => s.setDrawerTab);
  const pushToast = useUiStore((s) => s.pushToast);

  const conversationsById = useChatStore((s) => s.conversationsById);
  const groupIdToConversationId = useChatStore((s) => s.groupIdToConversationId);
  const messagesByChat = useChatStore((s) => s.messagesByChat);
  const hasMoreByChat = useChatStore((s) => s.hasMoreByChat);
  const typingByChat = useChatStore((s) => s.typingByChat);
  const presenceByUserId = useChatStore((s) => s.presenceByUserId);
  const maxSeqByChat = useChatStore((s) => s.maxSeqByChat);
  const connectionStatus = useChatStore((s) => s.connectionStatus);
  const applyConversationStatePatch = useChatStore((s) => s.applyConversationStatePatch);

  const [newGroupOpen, setNewGroupOpen] = useState(false);
  const [joinLinkOpen, setJoinLinkOpen] = useState(false);
  const [newChatOpen, setNewChatOpen] = useState(false);
  const [shareLocOpen, setShareLocOpen] = useState(false);
  const [dropPinOpen, setDropPinOpen] = useState(false);
  const [addExpenseOpen, setAddExpenseOpen] = useState(false);
  const [paymentModalState, setPaymentModalState] = useState({ open: false, prefill: null });
  const [lightboxMedia, setLightboxMedia] = useState(null);

  const currentUserId = profile?.id || user?.id || "";

  useEffect(() => {
    const cleanup = chatTransport.initAuthSubscription();
    return cleanup;
  }, []);

  const groupsQuery = useQuery({
    queryKey: ["groups"],
    queryFn: () => groupService.getMyGroups(),
  });

  useQuery({
    queryKey: ["messaging", "conversations"],
    queryFn: () => chatTransport.loadConversations(),
  });

  const invitationsQuery = useQuery({
    queryKey: ["invitations", "mine"],
    queryFn: () => groupService.getMyInvitations(),
  });

  const groups = useMemo(() => groupsQuery.data || [], [groupsQuery.data]);
  const selectedGroup = useMemo(
    () => groups.find((g) => g.id === activeChatId) || groups[0] || null,
    [groups, activeChatId]
  );

  const activeGroupId =
    groups.find((g) => g.id === activeChatId)?.id || null;

  const activeGroupMembersQuery = useQuery({
    queryKey: ["group", activeGroupId, "members"],
    queryFn: () => groupService.getGroupMembers(activeGroupId),
    enabled: Boolean(activeGroupId),
  });

  const activeGroupMediaQuery = useQuery({
    queryKey: ["media", "group", activeGroupId],
    queryFn: () => mediaService.getGroupMedia(activeGroupId),
    enabled: Boolean(activeGroupId),
  });

  const activeGroupLiveQuery = useQuery({
    queryKey: ["location", "live", activeGroupId],
    queryFn: () => locationService.getLiveLocations(activeGroupId),
    enabled: Boolean(activeGroupId),
  });

  const activeGroupPinsQuery = useQuery({
    queryKey: ["location", "pins", activeGroupId],
    queryFn: () => locationService.getPins(activeGroupId),
    enabled: Boolean(activeGroupId),
  });

  const memberNameMap = useMemo(() => {
    const map = {};
    for (const m of activeGroupMembersQuery.data || []) {
      const uid = String(m.user_id || m.id || "").toLowerCase();
      if (uid) {
        map[uid] = m.full_name || m.username || m.email || `Member ${uid.slice(0, 6)}`;
      }
    }
    return map;
  }, [activeGroupMembersQuery.data]);

  const directContacts = useMemo(() => {
    const me = String(currentUserId || "").toLowerCase();
    return (activeGroupMembersQuery.data || []).filter(
      (m) => String(m.user_id || m.id || "").toLowerCase() !== me
    );
  }, [activeGroupMembersQuery.data, currentUserId]);

  const chats = useMemo(() => {
    const groupChats = groups.map((g) => {
      const convId = groupIdToConversationId[String(g.id).toLowerCase()] || null;
      const conv = convId ? conversationsById[convId] : null;
      const convMessages = convId ? (messagesByChat[convId] || []) : [];
      const lastMsg = convMessages[convMessages.length - 1];
      const typingPeers = convId ? (typingByChat[convId] || []) : [];

      return {
        id: g.id,
        groupId: g.id,
        conversationId: convId,
        kind: "group",
        name: g.name,
        role: g.role,
        description: g.description,
        subtitle: g.description || "CircleUp Group",
        lastPreview: formatPaymentCardPreview(formatExpenseCardPreview(lastMsg?.text || conv?.lastMessagePreview)) || g.description || "Group collaboration workspace",
        lastTimestamp: lastMsg?.createdAt || conv?.lastMessageAt || g.updated_at || g.created_at,
        unreadCount: conv?.unreadCount || 0,
        pinned: Boolean(conv?.pinnedAt),
        archived: Boolean(conv?.archivedAt),
        typingText: typingPeers.length > 0 ? "typing..." : "",
        online: false,
        raw: g,
      };
    });

    const dms = Object.values(conversationsById)
      .filter((conv) => conv.kind === "direct")
      .map((conv) => {
        const peerId = getDirectPeerId(conv.directPairKey, currentUserId);
        const convMessages = messagesByChat[conv.id] || [];
        const lastMsg = convMessages[convMessages.length - 1];
        const typingPeers = typingByChat[conv.id] || [];
        const isOnline = peerId ? presenceByUserId[peerId]?.status === "online" : false;
        const resolvedName =
          conv.title ||
          (peerId && memberNameMap[peerId]) ||
          (peerId ? `Direct (${peerId.slice(0, 8)})` : "Direct Conversation");

        return {
          id: conv.id,
          groupId: null,
          conversationId: conv.id,
          peerId,
          kind: "direct",
          name: resolvedName,
          subtitle: isOnline ? "Online" : "Direct conversation",
          lastPreview: formatPaymentCardPreview(formatExpenseCardPreview(lastMsg?.text || conv.lastMessagePreview)) || (isOnline ? "Online" : "Tap to message"),
          lastTimestamp: lastMsg?.createdAt || conv.lastMessageAt || conv.updatedAt,
          unreadCount: conv.unreadCount || 0,
          pinned: Boolean(conv.pinnedAt),
          archived: Boolean(conv.archivedAt),
          typingText: typingPeers.length > 0 ? "typing..." : "",
          online: isOnline,
          raw: conv,
        };
      });

    return [...groupChats, ...dms];
  }, [groups, groupIdToConversationId, conversationsById, messagesByChat, typingByChat, presenceByUserId, currentUserId, memberNameMap]);

  const activeChat = useMemo(
    () => chats.find((c) => c.id === activeChatId) || null,
    [chats, activeChatId]
  );

  const activeConversationId = activeChat?.conversationId || null;

  // Ensure a group conversation record exists when user opens a group
  useEffect(() => {
    if (!activeChat || activeChat.kind !== "group" || activeChat.conversationId) {
      return;
    }
    let cancelled = false;
    void chatTransport
      .ensureGroupConversation(activeChat.id, { title: activeChat.name })
      .catch((err) => {
        if (!cancelled) {
          pushToast({
            title: "Unable to sync group chat",
            description: extractApiError(err),
            tone: "error",
          });
        }
      });
    return () => {
      cancelled = true;
    };
  }, [activeChat, pushToast]);

  // Load REST history + watermarks and join Socket.IO room when active conversation changes
  const activeHistoryQuery = useQuery({
    queryKey: ["messaging", "history", activeConversationId],
    queryFn: () => chatTransport.openConversation(activeConversationId),
    enabled: Boolean(activeConversationId),
    refetchOnWindowFocus: false,
  });

  useEffect(() => {
    if (activeHistoryQuery.error) {
      pushToast({
        title: "Unable to load messages",
        description: extractApiError(activeHistoryQuery.error),
        tone: "error",
      });
    }
  }, [activeHistoryQuery.error, pushToast]);

  useEffect(() => {
    if (!activeConversationId) return;
    return () => {
      chatTransport.leaveConversation(activeConversationId);
    };
  }, [activeConversationId]);

  // Mark latest incoming message read when window regains visibility
  useEffect(() => {
    if (!activeConversationId) return;
    const onVisibilityChange = () => {
      if (document.visibilityState === "visible") {
        const seq = maxSeqByChat[activeConversationId] ?? 0;
        if (seq > 0) {
          void chatTransport.markConversationRead(activeConversationId, seq).catch(() => {});
        }
      }
    };
    document.addEventListener("visibilitychange", onVisibilityChange);
    return () => document.removeEventListener("visibilitychange", onVisibilityChange);
  }, [activeConversationId, maxSeqByChat]);

  const watchedGroup = activeChat?.kind === "group" ? activeChat.groupId || activeChat.id : null;
  useEffect(() => {
    if (!currentUserId || !isCardId(watchedGroup)) return;
    let controller = null;
    let revision;
    let timer;
    let disposed = false;

    function stopCurrent() {
      controller?.abort();
      controller = null;
      clearTimeout(timer);
      timer = null;
    }

    async function poll() {
      if (disposed || document.visibilityState === "hidden") return;
      controller = new AbortController();
      const { signal } = controller;
      try {
        const event = await expenseService.watch(watchedGroup, revision, signal);
        if (disposed || signal.aborted || event?.groupId !== watchedGroup || !isCardId(event.revision)) return;
        if (revision !== event.revision) {
          revision = event.revision;
          void queryClient.invalidateQueries({ queryKey: ["expenses", watchedGroup] });
        }
        timer = setTimeout(poll, 350);
      } catch (error) {
        if (disposed || signal.aborted) return;
        if ([401, 403].includes(error.response?.status)) {
          void queryClient.invalidateQueries({ queryKey: ["expenses", watchedGroup] });
          return;
        }
        timer = setTimeout(poll, 15000);
      }
    }

    const onVisibility = () => {
      if (document.visibilityState === "hidden") {
        stopCurrent();
      } else if (!disposed) {
        stopCurrent();
        void poll();
      }
    };

    document.addEventListener("visibilitychange", onVisibility);
    if (document.visibilityState !== "hidden") void poll();
    return () => {
      disposed = true;
      document.removeEventListener("visibilitychange", onVisibility);
      stopCurrent();
    };
  }, [watchedGroup, currentUserId, queryClient]);

  const activeMessages = useMemo(() => {
    if (!activeChat) return [];
    const realtimeMsgs = (activeConversationId ? (messagesByChat[activeConversationId] || []) : []).map((m) => ({
      ...m,
      senderName: m.isOwn ? "You" : (memberNameMap[m.senderId] || m.senderName),
    }));

    if (activeChat.kind !== "group") {
      return realtimeMsgs;
    }

    const mediaMsgs = (activeGroupMediaQuery.data || []).map((m) => ({
      id: `media-${m.id}`,
      senderId: m.uploaded_by,
      senderName: m.uploaded_by === currentUserId ? "You" : (memberNameMap[String(m.uploaded_by || "").toLowerCase()] || `Member ${String(m.uploaded_by || "").slice(0, 6)}`),
      kind: "media",
      text: m.file_name,
      mediaAttachment: m,
      createdAt: m.created_at || new Date().toISOString(),
      isOwn: m.uploaded_by === currentUserId,
      deliveryState: "synced_attachment",
    }));

    const pinMsgs = (activeGroupPinsQuery.data || []).map((p) => ({
      id: `pin-${p.id}`,
      senderId: p.user_id,
      senderName: p.user_id === currentUserId ? "You" : (memberNameMap[String(p.user_id || "").toLowerCase()] || `Member ${String(p.user_id || "").slice(0, 6)}`),
      kind: "location",
      text: `Dropped pin: ${p.label}`,
      locationAttachment: {
        label: p.label,
        latitude: p.latitude,
        longitude: p.longitude,
      },
      createdAt: p.created_at || new Date().toISOString(),
      isOwn: p.user_id === currentUserId,
      deliveryState: "synced_attachment",
    }));

    return [...realtimeMsgs, ...mediaMsgs, ...pinMsgs].sort(
      (a, b) => new Date(a.createdAt).getTime() - new Date(b.createdAt).getTime()
    );
  }, [activeChat, activeConversationId, messagesByChat, activeGroupMediaQuery.data, activeGroupPinsQuery.data, currentUserId, memberNameMap]);

  const handleSelectChat = (chatId) => {
    setFocus(null);
    setActiveChatId(chatId);
    setDrawerTab(null);
  };

  const handleTogglePin = async (chat) => {
    try {
      let convId = chat.conversationId;
      if (!convId && chat.kind === "group") {
        const conv = await chatTransport.ensureGroupConversation(chat.id, { title: chat.name });
        convId = conv.id;
      }
      if (!convId) return;
      const updated = await messagingService.updateConversationState(convId, { pinned: !chat.pinned });
      applyConversationStatePatch(convId, updated);
    } catch (err) {
      pushToast({ title: "Pin update failed", description: extractApiError(err), tone: "error" });
    }
  };

  const handleToggleArchive = async (chat) => {
    try {
      let convId = chat.conversationId;
      if (!convId && chat.kind === "group") {
        const conv = await chatTransport.ensureGroupConversation(chat.id, { title: chat.name });
        convId = conv.id;
      }
      if (!convId) return;
      const updated = await messagingService.updateConversationState(convId, { archived: !chat.archived });
      applyConversationStatePatch(convId, updated);
    } catch (err) {
      pushToast({ title: "Archive update failed", description: extractApiError(err), tone: "error" });
    }
  };

  const handleSendMessage = async (text, extra = {}) => {
    if (!activeChat) return;
    try {
      let convId = activeChat.conversationId;
      if (!convId && activeChat.kind === "group") {
        const conv = await chatTransport.ensureGroupConversation(activeChat.id, { title: activeChat.name });
        convId = conv.id;
      }
      if (!convId) return;
      await chatTransport.sendMessage(convId, { text, ...extra });
    } catch (err) {
      pushToast({
        title: "Message not delivered",
        description: extractApiError(err),
        tone: "error",
      });
    }
  };

  const handleRetryMessage = async (clientMsgId) => {
    if (!activeConversationId) return;
    try {
      await chatTransport.retryMessage(activeConversationId, clientMsgId);
    } catch (err) {
      pushToast({
        title: "Retry failed",
        description: extractApiError(err),
        tone: "error",
      });
    }
  };

  const handleLoadOlderMessages = async () => {
    if (!activeConversationId) return;
    try {
      await chatTransport.loadOlderMessages(activeConversationId);
    } catch (err) {
      pushToast({
        title: "Unable to load older messages",
        description: extractApiError(err),
        tone: "error",
      });
    }
  };

  const handleComposerUploadImage = async (file, onProgress) => {
    if (!activeChat || activeChat.kind !== "group") return null;
    try {
      const uploaded = await mediaService.uploadImage({
        file,
        groupId: activeChat.id,
        onProgress,
      });
      await queryClient.invalidateQueries({ queryKey: ["media", "group", activeChat.id] });
      await queryClient.invalidateQueries({ queryKey: ["media", "storage", activeChat.id] });
      pushToast({ title: "Image shared to group", description: file.name, tone: "success" });
      return uploaded;
    } catch (err) {
      pushToast({ title: "Image upload failed", description: extractApiError(err), tone: "error" });
      throw err;
    }
  };

  const handleDownloadLightbox = async (media) => {
    try {
      const res = await mediaService.getDownloadUrl(media.id);
      if (res?.downloadUrl) {
        window.open(res.downloadUrl, "_blank", "noopener,noreferrer");
      }
    } catch (err) {
      pushToast({ title: "Download failed", description: extractApiError(err), tone: "error" });
    }
  };

  const isOwnerOfActiveGroup = Boolean(
    activeChat?.role === "OWNER" || activeChat?.raw?.owner_id === currentUserId
  );

  const mobileInConversation = activeRailTab === "chats" && Boolean(activeChat);

  return (
    <AppShellLayout
      unread={unread}
      user={profile || user}
      pendingInvitesCount={(invitationsQuery.data || []).length}
      mobileHideBottomNav={mobileInConversation}
    >
      {import.meta.env.VITE_NOTIFICATION_URL && user?.id && <NotificationCenter
        key={user.id} userId={user.id} groups={groups} setCount={setUnread}
        open={activeRailTab === "notifications"}
        navigate={n => {
          const target = destination(n, groups, chats);
          if (!target || target.tab === "events") return false;
          setActiveRailTab(target.tab);
          if (target.chat) handleSelectChat(target.chat);
          if (target.drawer) {
            setDrawerTab(target.drawer);
            setFocus(n);
          }
          return true;
        }}
      />}
      {activeRailTab === "chats" && (
        <>
          <div className={mobileInConversation ? "hidden md:flex h-full" : "flex h-full w-full md:w-auto"}>
            <ChatSidebar
              user={profile || user}
              chats={chats}
              isLoading={groupsQuery.isLoading}
              activeChatId={activeChatId}
              connectionStatus={connectionStatus}
              onSelectChat={handleSelectChat}
              onTogglePin={handleTogglePin}
              onToggleArchive={handleToggleArchive}
              onOpenNewGroup={() => setNewGroupOpen(true)}
              onOpenNewChat={() => setNewChatOpen(true)}
              onOpenJoinLink={() => setJoinLinkOpen(true)}
              onOpenProfile={() => setActiveRailTab("profile")}
            />
          </div>

          <div className={mobileInConversation ? "flex min-w-0 flex-1 h-full" : "hidden md:flex min-w-0 flex-1 h-full"}>
            {activeChat ? (
              <div className="flex min-w-0 flex-1 h-full">
                <ChatWindow
                  chat={activeChat}
                  messages={activeMessages}
                  membersCount={activeGroupMembersQuery.data?.length ?? 0}
                  liveLocationsCount={activeGroupLiveQuery.data?.length ?? 0}
                  connectionStatus={connectionStatus}
                  typingUsers={activeConversationId ? (typingByChat[activeConversationId] || []) : []}
                  hasMoreMessages={activeConversationId ? Boolean(hasMoreByChat[activeConversationId]) : false}
                  isLoadingHistory={activeHistoryQuery.isFetching}
                  onLoadOlderMessages={handleLoadOlderMessages}
                  drawerTab={drawerTab}
                  onToggleDrawerTab={(tab) => setDrawerTab(drawerTab === tab ? null : tab)}
                  onBackMobile={() => {
                    setActiveChatId(null);
                    setDrawerTab(null);
                  }}
                  onSendMessage={handleSendMessage}
                  onRetryMessage={handleRetryMessage}
                  onDiscardMessage={(clientMsgId) =>
                    activeConversationId && chatTransport.discardFailedMessage(activeConversationId, clientMsgId)
                  }
                  onTypingStart={() => activeConversationId && chatTransport.startTyping(activeConversationId)}
                  onTypingStop={() => activeConversationId && chatTransport.stopTyping(activeConversationId)}
                  onUploadImage={handleComposerUploadImage}
                  onOpenShareLocation={() => setShareLocOpen(true)}
                  onOpenDropPin={() => setDropPinOpen(true)}
                  onOpenAddExpense={() => setAddExpenseOpen(true)}
                  onOpenPaymentModal={() => setPaymentModalState({ open: true, prefill: null })}
                  onOpenMediaPreview={(m) => setLightboxMedia(m)}
                />

                <AnimatePresence>
                  {drawerTab && activeChat.kind === "group" && (
                    <motion.aside
                      initial={{ width: 0, opacity: 0 }}
                      animate={{ width: 350, opacity: 1 }}
                      exit={{ width: 0, opacity: 0 }}
                      transition={{ duration: 0.16 }}
                      className="fixed inset-0 z-40 flex h-full flex-col border-l border-[var(--cu-border)] bg-[var(--cu-surface)] md:static md:w-[350px] shrink-0 overflow-hidden"
                    >
                      <header className="flex items-center justify-between border-b border-[var(--cu-border)] px-4 py-3">
                        <div className="flex items-center gap-2">
                          {drawerTab === "info" && <ShieldCheck className="h-4 w-4 text-[var(--cu-accent)]" />}
                          {drawerTab === "media" && <ImageIcon className="h-4 w-4 text-[var(--cu-accent)]" />}
                          {drawerTab === "location" && <MapPin className="h-4 w-4 text-[var(--cu-accent)]" />}
                          {drawerTab === "expenses" && <ReceiptIndianRupee className="h-4 w-4 text-[var(--cu-accent)]" />}
                          {drawerTab === "payments" && <CreditCard className="h-4 w-4 text-[var(--cu-accent)]" />}
                          <h3 className="text-sm font-bold text-[var(--cu-text)]">
                            {drawerTab === "info"
                              ? "Group Info & Members"
                              : drawerTab === "media"
                              ? "Media Gallery"
                              : drawerTab === "expenses"
                              ? "Group Expenses"
                              : drawerTab === "payments"
                              ? "Group Payments (Test)"
                              : "Live Location & Pins"}
                          </h3>
                        </div>
                        <button
                          type="button"
                          onClick={() => setDrawerTab(null)}
                          aria-label="Close drawer"
                          className="rounded-lg p-1 text-[var(--cu-text-muted)] hover:bg-[var(--cu-surface-hover)]"
                        >
                          <X className="h-4 w-4" />
                        </button>
                      </header>

                      {drawerTab === "info" && (
                        <GroupInfoDrawer
                          group={activeChat.raw}
                          currentUserId={currentUserId}
                          onOpenExpensesTab={() => setDrawerTab("expenses")}
                          onGroupRemoved={() => {
                            setDrawerTab(null);
                            setActiveChatId(null);
                          }}
                        />
                      )}
                      {drawerTab === "expenses" && (
                        <GroupExpensesDrawer
                          initialExpenseId={focus?.group_id === activeChat.id && focus.resource_type === "expense" ? focus.resource_id : ""}
                          groupId={activeChat.id}
                          members={activeGroupMembersQuery.data || []}
                          currentUserId={currentUserId}
                          isOwner={isOwnerOfActiveGroup}
                          onOpenAddExpense={() => setAddExpenseOpen(true)}
                          onSendChatCard={(text) => handleSendMessage(text)}
                          onPaySuggestion={(suggestion) => {
                            const major = (BigInt(suggestion.amountMinor) / 100n).toString();
                            const rem = (BigInt(suggestion.amountMinor) % 100n).toString().padStart(2, "0");
                            setPaymentModalState({
                              open: true,
                              prefill: {
                                mode: suggestion.fromUserId === currentUserId ? "pay" : "request",
                                counterpartyId: suggestion.fromUserId === currentUserId ? suggestion.toUserId : suggestion.fromUserId,
                                amount: `${major}.${rem}`,
                                currency: suggestion.currency,
                                description: `Expense balance (${suggestion.currency})`,
                                fromExpense: true,
                              },
                            });
                          }}
                        />
                      )}
                      {drawerTab === "payments" && (
                        <GroupPaymentsDrawer
                          focusId={focus?.group_id === activeChat.id && focus.resource_type === "payment_request" ? focus.resource_id : ""}
                          groupId={activeChat.id}
                          members={activeGroupMembersQuery.data || []}
                          currentUserId={currentUserId}
                          isOwner={isOwnerOfActiveGroup}
                          onOpenRequestModal={(prefill) => setPaymentModalState({ open: true, prefill })}
                        />
                      )}
                      {drawerTab === "media" && (
                        <GroupMediaDrawer
                          groupId={activeChat.id}
                          currentUserId={currentUserId}
                          isOwner={isOwnerOfActiveGroup}
                          onSelectMedia={(m) => setLightboxMedia(m)}
                        />
                      )}
                      {drawerTab === "location" && (
                        <LocationDrawer
                          groupId={activeChat.id}
                          currentUserId={currentUserId}
                          onOpenShareModal={() => setShareLocOpen(true)}
                          onOpenPinModal={() => setDropPinOpen(true)}
                        />
                      )}
                    </motion.aside>
                  )}
                </AnimatePresence>
              </div>
            ) : (
              <div className="cu-chat-wallpaper flex flex-1 flex-col items-center justify-center p-8 text-center">
                <div className="max-w-md rounded-3xl border border-[var(--cu-border)] bg-[var(--cu-surface)]/95 p-8 shadow-[var(--cu-shadow)]">
                  <div className="mx-auto mb-4 flex justify-center">
                    <CircleUpLogo size={56} />
                  </div>
                  <h2 className="text-xl font-bold text-[var(--cu-text)]">CircleUp for Web</h2>
                  <p className="mt-2 text-sm leading-relaxed text-[var(--cu-text-muted)]">
                    Select a group or direct conversation from the sidebar to message in real time, share encrypted media vaults, and coordinate live group locations.
                  </p>
                  <div className="mt-6 flex flex-wrap justify-center gap-2.5">
                    <Button size="sm" onClick={() => setNewGroupOpen(true)}>
                      <UsersRound className="h-4 w-4" />
                      Create group
                    </Button>
                    <Button size="sm" variant="secondary" onClick={() => setJoinLinkOpen(true)}>
                      <Link2 className="h-4 w-4" />
                      Join by link
                    </Button>
                  </div>
                </div>
              </div>
            )}
          </div>
        </>
      )}

      {activeRailTab === "invitations" && (
        <InvitationsView
          onOpenJoinLink={() => setJoinLinkOpen(true)}
          onAcceptedGroup={(groupId) => {
            setActiveChatId(groupId);
            setActiveRailTab("chats");
          }}
        />
      )}

      {(activeRailTab === "media" || activeRailTab === "location") && (
        <div className="flex min-w-0 flex-1 flex-col overflow-hidden">
          <header className="flex flex-wrap items-center justify-between gap-3 border-b border-[var(--cu-border)] bg-[var(--cu-surface)] px-6 py-4">
            <div>
              <h2 className="text-lg font-bold text-[var(--cu-text)]">
                {activeRailTab === "media" ? "Group Media Explorer" : "Live Location & Pins"}
              </h2>
              <p className="text-xs text-[var(--cu-text-muted)]">
                Choose a CircleUp group to inspect its dedicated backend resources.
              </p>
            </div>
            {groups.length > 0 && (
              <select
                aria-label="Select active group"
                value={selectedGroup?.id || ""}
                onChange={(e) => setActiveChatId(e.target.value)}
                className="rounded-xl border border-[var(--cu-border)] bg-[var(--cu-surface-elevated)] px-3.5 py-2 text-sm text-[var(--cu-text)] outline-none focus:border-[var(--cu-accent)]"
              >
                {groups.map((g) => (
                  <option key={g.id} value={g.id}>
                    {g.name} ({g.role})
                  </option>
                ))}
              </select>
            )}
          </header>

          {!selectedGroup ? (
            <EmptyState
              icon={activeRailTab === "media" ? <ImageIcon className="h-6 w-6" /> : <MapPin className="h-6 w-6" />}
              title="No CircleUp groups yet"
              description="Create or join a group first so Media and Location operations have verified group membership."
              action={
                <Button size="sm" onClick={() => setNewGroupOpen(true)}>
                  Create your first group
                </Button>
              }
            />
          ) : activeRailTab === "media" ? (
            <GroupMediaDrawer
              groupId={selectedGroup.id}
              currentUserId={currentUserId}
              isOwner={selectedGroup.role === "OWNER" || selectedGroup.owner_id === currentUserId}
              onSelectMedia={(m) => setLightboxMedia(m)}
            />
          ) : (
            <LocationDrawer
              groupId={selectedGroup.id}
              currentUserId={currentUserId}
              onOpenShareModal={() => {
                setActiveChatId(selectedGroup.id);
                setShareLocOpen(true);
              }}
              onOpenPinModal={() => {
                setActiveChatId(selectedGroup.id);
                setDropPinOpen(true);
              }}
            />
          )}
        </div>
      )}

      {activeRailTab === "profile" && <ProfileView profile={profile || user} authUser={user} />}
      {activeRailTab === "settings" && <SettingsView />}

      {/* Modals */}
      <CreateGroupModal
        open={newGroupOpen}
        onClose={() => setNewGroupOpen(false)}
        onCreated={(group) => {
          if (group?.id) {
            setActiveChatId(group.id);
            setActiveRailTab("chats");
          }
        }}
      />

      <JoinByLinkModal
        open={joinLinkOpen}
        onClose={() => setJoinLinkOpen(false)}
        onJoined={(res) => {
          if (res?.group_id) {
            setActiveChatId(res.group_id);
            setActiveRailTab("chats");
          }
        }}
      />

      <NewPreviewChatModal
        open={newChatOpen}
        onClose={() => setNewChatOpen(false)}
        contacts={directContacts}
        onCreate={async (recipientUserId) => {
          const conv = await chatTransport.openDirectConversation(recipientUserId);
          setActiveChatId(conv.id);
          setActiveRailTab("chats");
        }}
      />

      {(activeChat?.id || selectedGroup?.id) && (
        <>
          <ShareLocationModal
            open={shareLocOpen}
            onClose={() => setShareLocOpen(false)}
            groupId={activeChat?.kind === "group" ? activeChat.id : selectedGroup?.id}
            onShared={() => {
              const gid = activeChat?.kind === "group" ? activeChat.id : selectedGroup?.id;
              queryClient.invalidateQueries({ queryKey: ["location", "live", gid] });
            }}
          />
          <CreatePinModal
            open={dropPinOpen}
            onClose={() => setDropPinOpen(false)}
            groupId={activeChat?.kind === "group" ? activeChat.id : selectedGroup?.id}
            onCreated={() => {
              const gid = activeChat?.kind === "group" ? activeChat.id : selectedGroup?.id;
              queryClient.invalidateQueries({ queryKey: ["location", "pins", gid] });
            }}
          />
          {activeChat?.kind === "group" && (
            <>
              <AddExpenseModal
                key={`${activeChat.id}-${addExpenseOpen}`}
                open={addExpenseOpen}
                onClose={() => setAddExpenseOpen(false)}
                groupId={activeChat.id}
                members={activeGroupMembersQuery.data || []}
                currentUserId={currentUserId}
                onSendChatCard={(text) => handleSendMessage(text)}
              />
              <PaymentRequestModal
                key={`pay-${activeChat.id}-${paymentModalState.open}`}
                open={paymentModalState.open}
                onClose={() => setPaymentModalState({ open: false, prefill: null })}
                groupId={activeChat.id}
                members={activeGroupMembersQuery.data || []}
                currentUserId={currentUserId}
                prefill={paymentModalState.prefill}
                onSendChatCard={(text) => handleSendMessage(text)}
              />
            </>
          )}
        </>
      )}

      <MediaLightbox
        media={lightboxMedia}
        onClose={() => setLightboxMedia(null)}
        onDownload={handleDownloadLightbox}
      />
    </AppShellLayout>
  );
}
