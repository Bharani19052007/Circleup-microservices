import {
  Search,
  X,
  MessageSquarePlus,
  UsersRound,
  Link2,
  MessagesSquare,
} from "lucide-react";
import { Avatar } from "../../../components/Avatar";
import { ChatListSkeleton } from "../../../components/Skeleton";
import { EmptyState } from "../../../components/EmptyState";
import { Button } from "../../../components/Button";
import { ChatListItem } from "./ChatListItem";
import { useChatStore } from "../../../store/chatStore";
import { cn } from "../../../lib/utils";

const FILTERS = [
  { id: "all", label: "All" },
  { id: "unread", label: "Unread" },
  { id: "groups", label: "Groups" },
  { id: "direct", label: "Direct" },
  { id: "archived", label: "Archived" },
];

const STATUS_BADGE = {
  connected: { label: "Live", dot: "bg-emerald-500" },
  connecting: { label: "Connecting", dot: "bg-amber-500" },
  reconnecting: { label: "Reconnecting", dot: "bg-amber-500" },
  auth_expired: { label: "Session expired", dot: "bg-red-500" },
  disconnected: { label: "Offline", dot: "bg-slate-400" },
};

export function ChatSidebar({
  user,
  chats,
  isLoading,
  activeChatId,
  connectionStatus = "disconnected",
  onSelectChat,
  onTogglePin,
  onToggleArchive,
  onOpenNewGroup,
  onOpenNewChat,
  onOpenJoinLink,
  onOpenProfile,
}) {
  const filterTab = useChatStore((s) => s.filterTab);
  const setFilterTab = useChatStore((s) => s.setFilterTab);
  const searchQuery = useChatStore((s) => s.searchQuery);
  const setSearchQuery = useChatStore((s) => s.setSearchQuery);

  const normalizedQuery = searchQuery.trim().toLowerCase();

  const filteredChats = chats
    .filter((chat) => {
      const isArchived = Boolean(chat.archived);
      if (filterTab === "archived") {
        if (!isArchived) return false;
      } else if (isArchived) {
        return false;
      }

      if (filterTab === "unread" && !(chat.unreadCount > 0)) return false;
      if (filterTab === "groups" && chat.kind !== "group") return false;
      if (filterTab === "direct" && chat.kind !== "direct") return false;

      if (normalizedQuery) {
        const hay = `${chat.name} ${chat.subtitle || ""} ${chat.lastPreview || ""}`.toLowerCase();
        return hay.includes(normalizedQuery);
      }
      return true;
    })
    .sort((a, b) => {
      const aPinned = a.pinned ? 1 : 0;
      const bPinned = b.pinned ? 1 : 0;
      if (aPinned !== bPinned) return bPinned - aPinned;
      const aTs = a.lastTimestamp ? new Date(a.lastTimestamp).getTime() : 0;
      const bTs = b.lastTimestamp ? new Date(b.lastTimestamp).getTime() : 0;
      return bTs - aTs;
    });

  const displayName = user?.full_name || user?.username || user?.email || "CircleUp Member";
  const statusInfo = STATUS_BADGE[connectionStatus] || STATUS_BADGE.disconnected;

  return (
    <section
      aria-label="Conversations Sidebar"
      className="flex h-full w-full flex-col border-r border-[var(--cu-border)] bg-[var(--cu-surface)] md:w-[350px] lg:w-[380px] shrink-0"
    >
      {/* Top sidebar header */}
      <header className="flex items-center justify-between px-4 py-3 border-b border-[var(--cu-border)]">
        <div className="flex items-center gap-2.5 min-w-0">
          <button
            type="button"
            onClick={onOpenProfile}
            className="rounded-full transition hover:opacity-90 md:hidden"
            title="Profile"
          >
            <Avatar src={user?.avatar_url} name={displayName} size="sm" />
          </button>
          <div className="flex items-center gap-2 min-w-0">
            <h1 className="text-lg font-bold tracking-tight text-[var(--cu-text)]">Chats</h1>
            <span
              title={`WebSocket status: ${statusInfo.label}`}
              className="inline-flex items-center gap-1 rounded-full border border-[var(--cu-border)] bg-[var(--cu-surface-elevated)] px-2 py-0.5 text-[10px] font-medium text-[var(--cu-text-muted)]"
            >
              <span className={cn("h-1.5 w-1.5 rounded-full", statusInfo.dot)} />
              {statusInfo.label}
            </span>
          </div>
        </div>

        <div className="flex items-center gap-1">
          <button
            type="button"
            onClick={onOpenJoinLink}
            title="Join group with invite token"
            aria-label="Join group with invite token"
            className="flex h-9 w-9 items-center justify-center rounded-xl text-[var(--cu-text-muted)] transition hover:bg-[var(--cu-surface-hover)] hover:text-[var(--cu-text)] cursor-pointer"
          >
            <Link2 className="h-[18px] w-[18px]" />
          </button>
          <button
            type="button"
            onClick={onOpenNewChat}
            title="New direct chat"
            aria-label="New direct chat"
            className="flex h-9 w-9 items-center justify-center rounded-xl text-[var(--cu-text-muted)] transition hover:bg-[var(--cu-surface-hover)] hover:text-[var(--cu-text)] cursor-pointer"
          >
            <MessageSquarePlus className="h-[18px] w-[18px]" />
          </button>
          <button
            type="button"
            onClick={onOpenNewGroup}
            title="Create new group"
            aria-label="Create new group"
            className="flex h-9 w-9 items-center justify-center rounded-xl bg-[var(--cu-accent-soft)] text-[var(--cu-accent)] transition hover:bg-[var(--cu-accent)] hover:text-white cursor-pointer"
          >
            <UsersRound className="h-[18px] w-[18px]" />
          </button>
        </div>
      </header>

      {/* Search bar + filters */}
      <div className="space-y-2.5 px-3 py-2.5 border-b border-[var(--cu-border)]">
        <div className="relative flex items-center">
          <Search className="pointer-events-none absolute left-3 h-4 w-4 text-[var(--cu-text-subtle)]" />
          <input
            type="text"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            placeholder="Search groups, contacts, or messages..."
            aria-label="Search conversations"
            className="w-full rounded-xl bg-[var(--cu-surface-elevated)] py-2 pl-9 pr-8 text-sm text-[var(--cu-text)] placeholder:text-[var(--cu-text-subtle)] outline-none ring-1 ring-transparent transition focus:ring-[var(--cu-accent)]/40"
          />
          {searchQuery && (
            <button
              type="button"
              onClick={() => setSearchQuery("")}
              aria-label="Clear search"
              className="absolute right-2.5 rounded p-0.5 text-[var(--cu-text-subtle)] hover:text-[var(--cu-text)]"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          )}
        </div>

        <div className="flex items-center gap-1.5 overflow-x-auto pb-0.5 cu-scroll">
          {FILTERS.map((tab) => (
            <button
              key={tab.id}
              type="button"
              onClick={() => setFilterTab(tab.id)}
              className={cn(
                "shrink-0 rounded-full px-3 py-1 text-xs font-medium transition cursor-pointer",
                filterTab === tab.id
                  ? "bg-[var(--cu-accent-soft)] text-[var(--cu-accent)] font-semibold"
                  : "bg-[var(--cu-surface-elevated)] text-[var(--cu-text-muted)] hover:bg-[var(--cu-surface-hover)]"
              )}
            >
              {tab.label}
            </button>
          ))}
        </div>
      </div>

      {/* Chat list */}
      <div className="cu-scroll flex-1 overflow-y-auto px-2 py-2">
        {isLoading ? (
          <ChatListSkeleton />
        ) : filteredChats.length === 0 ? (
          <EmptyState
            icon={<MessagesSquare className="h-6 w-6" />}
            title="No matching conversations"
            description={
              searchQuery
                ? "Try a different group name or keyword."
                : "Create a CircleUp group or start a direct chat to message in real time."
            }
            action={
              !searchQuery && (
                <Button size="sm" onClick={onOpenNewGroup}>
                  Create group
                </Button>
              )
            }
          />
        ) : (
          <div className="space-y-0.5">
            {filteredChats.map((chat) => (
              <ChatListItem
                key={chat.id}
                chat={chat}
                active={chat.id === activeChatId}
                pinned={Boolean(chat.pinned)}
                archived={Boolean(chat.archived)}
                onSelect={onSelectChat}
                onTogglePin={(c) => onTogglePin?.(c)}
                onToggleArchive={(c) => onToggleArchive?.(c)}
              />
            ))}
          </div>
        )}
      </div>
    </section>
  );
}
