import { useEffect, useMemo, useRef, useState } from "react";
import {
  ArrowLeft,
  CreditCard,
  Search,
  Phone,
  Video,
  Info,
  Image as ImageIcon,
  MapPin,
  ReceiptIndianRupee,
  X,
  Users,
  WifiOff,
  Loader2,
} from "lucide-react";
import { Avatar } from "../../../components/Avatar";
import { MessageBubble } from "./MessageBubble";
import { MessageComposer } from "./MessageComposer";
import { LiveKitCallModal } from "../../../components/LiveKitCallModal";
import { callService } from "../../../services/callService";
import { formatDayLabel, cn } from "../../../lib/utils";

export function ChatWindow({
  chat,
  messages,
  membersCount = 0,
  liveLocationsCount = 0,
  connectionStatus = "disconnected",
  typingUsers = [],
  hasMoreMessages = false,
  isLoadingHistory = false,
  onLoadOlderMessages,
  drawerTab,
  onToggleDrawerTab,
  onBackMobile,
  onSendMessage,
  onRetryMessage,
  onDiscardMessage,
  onTypingStart,
  onTypingStop,
  onUploadImage,
  onOpenShareLocation,
  onOpenDropPin,
  onOpenAddExpense,
  onOpenPaymentModal,
  onOpenMediaPreview,
}) {
  const [searchOpen, setSearchOpen] = useState(false);
  const [inChatQuery, setInChatQuery] = useState("");
  const [callModal, setCallModal] = useState(null); // null | "voice" | "video"
  const [activeCallState, setActiveCallState] = useState({ groupId: null, session: null });
  const endRef = useRef(null);

  const isGroup = chat.kind === "group";
  const groupId = isGroup ? chat.groupId || chat.id : null;
  const activeCall = isGroup && activeCallState.groupId === groupId ? activeCallState.session : null;

  useEffect(() => {
    if (!isGroup || !groupId) return undefined;
    let cancelled = false;
    const poll = () => {
      callService.getActiveCall(groupId)
        .then((session) => {
          if (!cancelled) setActiveCallState({ groupId, session });
        })
        .catch(() => {
          // Silently ignore when calling is disabled (404/network)
        });
    };
    poll();
    const timer = setInterval(poll, 20_000);
    return () => {
      cancelled = true;
      clearInterval(timer);
    };
  }, [isGroup, groupId]);

  const visibleMessages = useMemo(() => {
    const q = inChatQuery.trim().toLowerCase();
    if (!q) return messages;
    return messages.filter((m) =>
      `${m.text || ""} ${m.senderName || ""} ${m.mediaAttachment?.file_name || ""}`
        .toLowerCase()
        .includes(q)
    );
  }, [messages, inChatQuery]);

  const lastMessageId = visibleMessages[visibleMessages.length - 1]?.id ?? null;

  useEffect(() => {
    endRef.current?.scrollIntoView({ behavior: "smooth" });
  }, [lastMessageId, chat?.id]);

  const timelineItems = useMemo(() => {
    const items = [];
    let lastDay = "";
    for (const msg of visibleMessages) {
      const day = formatDayLabel(msg.createdAt);
      if (day && day !== lastDay) {
        items.push({ type: "date", id: `date-${day}-${msg.id}`, label: day });
        lastDay = day;
      }
      items.push({ type: "msg", id: msg.id, message: msg });
    }
    return items;
  }, [visibleMessages]);

  const typingText = typingUsers.length > 0
    ? (isGroup ? `${typingUsers.length} typing...` : "typing...")
    : "";

  return (
    <div className="flex min-w-0 flex-1 flex-col bg-[var(--cu-shell)]">
      {/* Conversation Header */}
      <header className="flex items-center justify-between gap-2 border-b border-[var(--cu-border)] bg-[var(--cu-surface-elevated)] px-3 py-2.5 sm:px-4">
        <div className="flex min-w-0 items-center gap-2.5">
          <button
            type="button"
            onClick={onBackMobile}
            aria-label="Back to conversations"
            className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl text-[var(--cu-text-muted)] hover:bg-[var(--cu-surface-hover)] md:hidden"
          >
            <ArrowLeft className="h-5 w-5" />
          </button>

          <button
            type="button"
            onClick={() => isGroup && onToggleDrawerTab("info")}
            className="flex min-w-0 items-center gap-2.5 text-left cursor-pointer"
          >
            <Avatar name={chat.name} isGroup={isGroup} online={chat.online} size="md" />
            <div className="min-w-0">
              <div className="flex items-center gap-2">
                <h2 className="truncate text-sm font-bold text-[var(--cu-text)]">{chat.name}</h2>
              </div>
              <p className="truncate text-xs text-[var(--cu-text-muted)]">
                {typingText ? (
                  <span className="font-medium text-[var(--cu-accent)]">{typingText}</span>
                ) : isGroup ? (
                  <span className="inline-flex items-center gap-2">
                    <span>{membersCount || 1} member{membersCount === 1 ? "" : "s"}</span>
                    {liveLocationsCount > 0 && (
                      <span className="inline-flex items-center gap-1 text-[var(--cu-accent)] font-medium">
                        • {liveLocationsCount} sharing live location
                      </span>
                    )}
                  </span>
                ) : chat.online ? (
                  "Online"
                ) : (
                  "Offline"
                )}
              </p>
            </div>
          </button>
        </div>

        <div className="flex items-center gap-1">
          <button
            type="button"
            onClick={() => setCallModal(activeCall?.call_type || "voice")}
            title={activeCall ? "Join active voice call" : "Start voice call"}
            aria-label="Voice call"
            className={cn(
              "flex h-9 w-9 items-center justify-center rounded-xl transition hover:bg-[var(--cu-surface-hover)] cursor-pointer",
              activeCall?.call_type === "voice" ? "text-[var(--cu-accent)]" : "text-[var(--cu-text-muted)]"
            )}
          >
            <Phone className="h-[18px] w-[18px]" />
          </button>
          <button
            type="button"
            onClick={() => setCallModal("video")}
            title={activeCall?.call_type === "video" ? "Join active video call" : "Start video call"}
            aria-label="Video call"
            className={cn(
              "flex h-9 w-9 items-center justify-center rounded-xl transition hover:bg-[var(--cu-surface-hover)] cursor-pointer",
              activeCall?.call_type === "video" ? "text-[var(--cu-accent)]" : "text-[var(--cu-text-muted)]"
            )}
          >
            <Video className="h-[18px] w-[18px]" />
          </button>

          <button
            type="button"
            onClick={() => {
              setSearchOpen((v) => !v);
              setInChatQuery("");
            }}
            title="Search in conversation"
            aria-label="Search in conversation"
            className={cn(
              "flex h-9 w-9 items-center justify-center rounded-xl transition cursor-pointer",
              searchOpen
                ? "bg-[var(--cu-accent-soft)] text-[var(--cu-accent)]"
                : "text-[var(--cu-text-muted)] hover:bg-[var(--cu-surface-hover)]"
            )}
          >
            <Search className="h-[18px] w-[18px]" />
          </button>

          {isGroup && (
            <>
              <button
                type="button"
                onClick={() => onToggleDrawerTab("media")}
                title="Group media gallery"
                aria-label="Group media gallery"
                className={cn(
                  "flex h-9 w-9 items-center justify-center rounded-xl transition cursor-pointer",
                  drawerTab === "media"
                    ? "bg-[var(--cu-accent-soft)] text-[var(--cu-accent)]"
                    : "text-[var(--cu-text-muted)] hover:bg-[var(--cu-surface-hover)]"
                )}
              >
                <ImageIcon className="h-[18px] w-[18px]" />
              </button>
              <button
                type="button"
                onClick={() => onToggleDrawerTab("location")}
                title="Live location & pins"
                aria-label="Live location and pins"
                className={cn(
                  "flex h-9 w-9 items-center justify-center rounded-xl transition cursor-pointer",
                  drawerTab === "location"
                    ? "bg-[var(--cu-accent-soft)] text-[var(--cu-accent)]"
                    : "text-[var(--cu-text-muted)] hover:bg-[var(--cu-surface-hover)]"
                )}
              >
                <MapPin className="h-[18px] w-[18px]" />
              </button>
              <button
                type="button"
                onClick={() => onToggleDrawerTab("expenses")}
                title="Group expenses & balances"
                aria-label="Group expenses and balances"
                className={cn(
                  "flex h-9 w-9 items-center justify-center rounded-xl transition cursor-pointer",
                  drawerTab === "expenses"
                    ? "bg-[var(--cu-accent-soft)] text-[var(--cu-accent)]"
                    : "text-[var(--cu-text-muted)] hover:bg-[var(--cu-surface-hover)]"
                )}
              >
                <ReceiptIndianRupee className="h-[18px] w-[18px]" />
              </button>
              <button
                type="button"
                onClick={() => onToggleDrawerTab("payments")}
                title="Group sandbox payments"
                aria-label="Group sandbox payments"
                className={cn(
                  "flex h-9 w-9 items-center justify-center rounded-xl transition cursor-pointer",
                  drawerTab === "payments"
                    ? "bg-[var(--cu-accent-soft)] text-[var(--cu-accent)]"
                    : "text-[var(--cu-text-muted)] hover:bg-[var(--cu-surface-hover)]"
                )}
              >
                <CreditCard className="h-[18px] w-[18px]" />
              </button>
              <button
                type="button"
                onClick={() => onToggleDrawerTab("info")}
                title="Group info & members"
                aria-label="Group info and members"
                className={cn(
                  "flex h-9 w-9 items-center justify-center rounded-xl transition cursor-pointer",
                  drawerTab === "info"
                    ? "bg-[var(--cu-accent-soft)] text-[var(--cu-accent)]"
                    : "text-[var(--cu-text-muted)] hover:bg-[var(--cu-surface-hover)]"
                )}
              >
                <Info className="h-[18px] w-[18px]" />
              </button>
            </>
          )}
        </div>
      </header>

      {/* In-conversation search bar */}
      {searchOpen && (
        <div className="flex items-center gap-2 border-b border-[var(--cu-border)] bg-[var(--cu-surface)] px-4 py-2">
          <Search className="h-4 w-4 text-[var(--cu-text-subtle)]" />
          <input
            type="text"
            autoFocus
            value={inChatQuery}
            onChange={(e) => setInChatQuery(e.target.value)}
            placeholder="Filter messages in this thread..."
            className="flex-1 bg-transparent text-sm text-[var(--cu-text)] outline-none"
          />
          <button
            type="button"
            onClick={() => {
              setSearchOpen(false);
              setInChatQuery("");
            }}
            className="rounded p-1 text-[var(--cu-text-subtle)] hover:text-[var(--cu-text)]"
          >
            <X className="h-4 w-4" />
          </button>
        </div>
      )}

      {/* Active group call banner */}
      {isGroup && activeCall && !callModal && (
        <div className="flex items-center justify-between gap-2 border-b border-[var(--cu-border)] bg-[var(--cu-accent-soft)] px-4 py-2 text-xs">
          <span className="font-medium text-[var(--cu-text)]">
            Active {activeCall.call_type === "video" ? "video" : "voice"} call in {chat.name}
          </span>
          <button
            type="button"
            onClick={() => setCallModal(activeCall.call_type || "voice")}
            className="rounded-lg bg-[var(--cu-accent)] px-3 py-1 font-semibold text-white cursor-pointer"
          >
            Join Call
          </button>
        </div>
      )}

      {/* Connection status notice when not live */}
      {connectionStatus !== "connected" && (
        <div className="flex items-center justify-center gap-2 border-b border-[var(--cu-border)]/70 bg-amber-500/10 px-3 py-1.5 text-[11px] text-[var(--cu-text-muted)]">
          <WifiOff className="h-3.5 w-3.5 shrink-0 text-amber-500" />
          <span>
            {connectionStatus === "auth_expired"
              ? "Session expired — please sign in again to resume real-time sync."
              : connectionStatus === "reconnecting" || connectionStatus === "connecting"
              ? "Connecting to CircleUp real-time messaging..."
              : "Offline — messages sent now will retry or fall back to REST."}
          </span>
        </div>
      )}

      {/* Messages canvas */}
      <div className="cu-chat-wallpaper cu-scroll flex-1 overflow-y-auto px-3 py-4 sm:px-6">
        {hasMoreMessages && onLoadOlderMessages && (
          <div className="mb-3 flex justify-center">
            <button
              type="button"
              disabled={isLoadingHistory}
              onClick={onLoadOlderMessages}
              className="rounded-full border border-[var(--cu-border)] bg-[var(--cu-surface)] px-3.5 py-1 text-xs font-medium text-[var(--cu-text-muted)] shadow-xs transition hover:bg-[var(--cu-surface-hover)] disabled:opacity-50 cursor-pointer"
            >
              {isLoadingHistory ? "Loading history..." : "Load older messages"}
            </button>
          </div>
        )}

        {isLoadingHistory && timelineItems.length === 0 ? (
          <div className="flex items-center justify-center py-12 text-xs text-[var(--cu-text-muted)]">
            <Loader2 className="mr-2 h-4 w-4 animate-spin text-[var(--cu-accent)]" />
            Syncing messages...
          </div>
        ) : timelineItems.length === 0 ? (
          <div className="mx-auto my-8 max-w-md rounded-2xl border border-[var(--cu-border)] bg-[var(--cu-surface)]/95 p-5 text-center shadow-sm">
            <div className="mx-auto mb-3 flex h-11 w-11 items-center justify-center rounded-xl bg-[var(--cu-accent-soft)] text-[var(--cu-accent)]">
              <Users className="h-5 w-5" />
            </div>
            <p className="text-sm font-semibold text-[var(--cu-text)]">
              {inChatQuery ? "No matching messages" : `Welcome to ${chat.name}`}
            </p>
            <p className="mt-1 text-xs leading-relaxed text-[var(--cu-text-muted)]">
              {inChatQuery
                ? "Clear the search filter to see the full stream."
                : isGroup
                ? "Messages, group media, and live locations sync in real time with your CircleUp group."
                : "Start your direct conversation in real time."}
            </p>
          </div>
        ) : (
          <div className="mx-auto flex max-w-3xl flex-col gap-2">
            {timelineItems.map((item) =>
              item.type === "date" ? (
                <div key={item.id} className="my-2 flex justify-center">
                  <span className="rounded-lg border border-[var(--cu-border)] bg-[var(--cu-surface)]/95 px-3 py-1 text-[11px] font-medium text-[var(--cu-text-muted)] shadow-xs">
                    {item.label}
                  </span>
                </div>
              ) : (
                <MessageBubble
                  groupId={groupId}
                  key={item.id}
                  message={item.message}
                  isGroup={isGroup}
                  onOpenMedia={onOpenMediaPreview}
                  onOpenLocation={() => onToggleDrawerTab("location")}
                  onOpenExpenses={() => onToggleDrawerTab("expenses")}
                  onOpenPayments={() => onToggleDrawerTab("payments")}
                  onRetry={(clientMsgId) => onRetryMessage?.(clientMsgId)}
                  onDiscard={(clientMsgId) => onDiscardMessage?.(clientMsgId)}
                />
              )
            )}
            <div ref={endRef} />
          </div>
        )}
      </div>

      {/* Composer */}
      <MessageComposer
        chat={chat}
        onSendMessage={onSendMessage}
        onUploadImage={onUploadImage}
        onOpenShareLocation={onOpenShareLocation}
        onOpenDropPin={onOpenDropPin}
        onOpenAddExpense={onOpenAddExpense}
        onOpenPaymentModal={onOpenPaymentModal}
        onTypingStart={onTypingStart}
        onTypingStop={onTypingStop}
      />

      <LiveKitCallModal
        key={`${groupId || "direct"}:${callModal || "closed"}`}
        open={Boolean(callModal)}
        mode={callModal || "voice"}
        groupId={groupId}
        chatName={chat.name}
        isGroup={isGroup}
        initialActiveCall={activeCall}
        onCallStateChanged={(next) => setActiveCallState({ groupId, session: next })}
        onClose={() => setCallModal(null)}
      />
    </div>
  );
}
