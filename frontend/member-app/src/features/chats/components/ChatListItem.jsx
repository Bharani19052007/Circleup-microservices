import { Pin, Archive } from "lucide-react";
import { Avatar } from "../../../components/Avatar";
import { cn, formatMessageTime } from "../../../lib/utils";

export function ChatListItem({
  chat,
  active,
  pinned,
  archived,
  onSelect,
  onTogglePin,
  onToggleArchive,
}) {
  return (
    <div
      role="button"
      tabIndex={0}
      onClick={() => onSelect(chat.id)}
      onKeyDown={(e) => {
        if (e.key === "Enter" || e.key === " ") {
          e.preventDefault();
          onSelect(chat.id);
        }
      }}
      className={cn(
        "group relative flex cursor-pointer items-center gap-3 rounded-xl px-3 py-2.5 transition-colors outline-none",
        active
          ? "bg-[var(--cu-surface-active)]"
          : "hover:bg-[var(--cu-surface-hover)]"
      )}
    >
      <Avatar
        name={chat.name}
        isGroup={chat.kind === "group"}
        online={chat.online}
        size="md"
      />

      <div className="min-w-0 flex-1">
        <div className="flex items-center justify-between gap-2">
          <div className="flex min-w-0 items-center gap-1.5">
            <span className="truncate text-sm font-semibold text-[var(--cu-text)]">
              {chat.name}
            </span>
            {chat.role && (
              <span className="shrink-0 rounded bg-[var(--cu-accent-soft)] px-1.5 py-0.5 text-[10px] font-semibold uppercase text-[var(--cu-accent)]">
                {chat.role}
              </span>
            )}
          </div>
          <span className="shrink-0 text-[11px] text-[var(--cu-text-subtle)]">
            {formatMessageTime(chat.lastTimestamp)}
          </span>
        </div>

        <div className="mt-0.5 flex items-center justify-between gap-2">
          <p
            className={cn(
              "truncate text-xs",
              chat.typingText
                ? "font-medium text-[var(--cu-accent)]"
                : "text-[var(--cu-text-muted)]"
            )}
          >
            {chat.typingText || chat.lastPreview || chat.subtitle || "Tap to open conversation"}
          </p>

          <div className="flex shrink-0 items-center gap-1">
            {pinned && <Pin className="h-3 w-3 text-[var(--cu-text-subtle)]" />}
            {chat.unreadCount > 0 && (
              <span className="flex h-5 min-w-5 items-center justify-center rounded-full bg-[var(--cu-accent)] px-1.5 text-[11px] font-bold text-white">
                {chat.unreadCount}
              </span>
            )}
          </div>
        </div>
      </div>

      {/* Subtle hover pin/archive controls */}
      <div
        className="hidden items-center gap-0.5 group-hover:flex"
        onClick={(e) => e.stopPropagation()}
      >
        <button
          type="button"
          onClick={() => onTogglePin(chat)}
          title={pinned ? "Unpin conversation" : "Pin conversation"}
          className="rounded-lg p-1 text-[var(--cu-text-subtle)] hover:bg-[var(--cu-surface)] hover:text-[var(--cu-text)]"
        >
          <Pin className={cn("h-3.5 w-3.5", pinned && "text-[var(--cu-accent)]")} />
        </button>
        <button
          type="button"
          onClick={() => onToggleArchive(chat)}
          title={archived ? "Unarchive conversation" : "Archive conversation"}
          className="rounded-lg p-1 text-[var(--cu-text-subtle)] hover:bg-[var(--cu-surface)] hover:text-[var(--cu-text)]"
        >
          <Archive className={cn("h-3.5 w-3.5", archived && "text-[var(--cu-accent)]")} />
        </button>
      </div>
    </div>
  );
}
