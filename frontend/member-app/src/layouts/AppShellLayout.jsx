import {
  MessageSquare,
  Bell,
  MailCheck,
  Image as ImageIcon,
  MapPin,
  Settings,
  Sun,
  Moon,
} from "lucide-react";
import { CircleUpLogo } from "../components/CircleUpLogo";
import { Avatar } from "../components/Avatar";
import { ToastHost } from "../components/ToastHost";
import { useTheme } from "../hooks/useTheme";
import { useUiStore } from "../store/uiStore";
import { cn } from "../lib/utils";

const RAIL_ITEMS = [
  { id: "chats", label: "Chats", icon: MessageSquare },
  ...(import.meta.env.VITE_NOTIFICATION_URL ? [{id:"notifications", label:"Alerts", icon:Bell}] : []),
  { id: "invitations", label: "Invites", icon: MailCheck },
  { id: "media", label: "Media", icon: ImageIcon },
  { id: "location", label: "Location", icon: MapPin },
];

export function AppShellLayout({
  user,
  pendingInvitesCount = 0,
  unread = 0,
  mobileHideBottomNav = false,
  children,
}) {
  const { theme, toggleTheme } = useTheme();
  const activeRailTab = useUiStore((s) => s.activeRailTab);
  const setActiveRailTab = useUiStore((s) => s.setActiveRailTab);

  const displayName = user?.full_name || user?.username || user?.email || "CircleUp Member";

  return (
    <div className="flex h-screen w-screen overflow-hidden bg-[var(--cu-backdrop)] lg:p-3">
      <div className="flex h-full w-full overflow-hidden border-[var(--cu-border)] bg-[var(--cu-shell)] shadow-[var(--cu-shadow)] lg:rounded-2xl lg:border">
        {/* Desktop compact WhatsApp Web-style vertical rail */}
        <aside
          aria-label="Primary Navigation"
          className="hidden w-[62px] shrink-0 flex-col items-center justify-between border-r border-[var(--cu-border)] bg-[var(--cu-rail)] py-3 md:flex"
        >
          <div className="flex flex-col items-center gap-2">
            <button
              type="button"
              onClick={() => setActiveRailTab("chats")}
              className="mb-2 rounded-xl p-1 transition hover:opacity-90"
              title="CircleUp Workspace"
            >
              <CircleUpLogo size={34} />
            </button>

            {RAIL_ITEMS.map((item) => {
              const Icon = item.icon;
              const isActive = activeRailTab === item.id;
              return (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => setActiveRailTab(item.id)}
                  title={item.label}
                  aria-label={item.label}
                  aria-current={isActive ? "page" : undefined}
                  className={cn(
                    "relative flex h-10 w-10 items-center justify-center rounded-xl transition cursor-pointer",
                    isActive
                      ? "bg-[var(--cu-accent-soft)] text-[var(--cu-accent)]"
                      : "text-[var(--cu-text-muted)] hover:bg-[var(--cu-surface-hover)] hover:text-[var(--cu-text)]"
                  )}
                >
                  <Icon className="h-5 w-5" />
                  {item.id === "notifications" && unread > 0 && <span className="absolute -right-1 top-0 rounded-full bg-[var(--cu-accent)] px-1 text-xs text-white">{Math.min(unread,99)}</span>}
                  {item.id === "invitations" && pendingInvitesCount > 0 && (
                    <span className="absolute -right-0.5 -top-0.5 flex h-4 min-w-4 items-center justify-center rounded-full bg-[var(--cu-accent)] px-1 text-[10px] font-bold text-white">
                      {pendingInvitesCount}
                    </span>
                  )}
                </button>
              );
            })}
          </div>

          <div className="flex flex-col items-center gap-2">
            <button
              type="button"
              onClick={toggleTheme}
              title={theme === "dark" ? "Switch to light mode" : "Switch to dark mode"}
              aria-label="Toggle color theme"
              className="flex h-10 w-10 items-center justify-center rounded-xl text-[var(--cu-text-muted)] transition hover:bg-[var(--cu-surface-hover)] hover:text-[var(--cu-text)] cursor-pointer"
            >
              {theme === "dark" ? <Sun className="h-5 w-5" /> : <Moon className="h-5 w-5" />}
            </button>

            <button
              type="button"
              onClick={() => setActiveRailTab("settings")}
              title="Settings"
              aria-label="Settings"
              className={cn(
                "flex h-10 w-10 items-center justify-center rounded-xl transition cursor-pointer",
                activeRailTab === "settings"
                  ? "bg-[var(--cu-accent-soft)] text-[var(--cu-accent)]"
                  : "text-[var(--cu-text-muted)] hover:bg-[var(--cu-surface-hover)] hover:text-[var(--cu-text)]"
              )}
            >
              <Settings className="h-5 w-5" />
            </button>

            <button
              type="button"
              onClick={() => setActiveRailTab("profile")}
              title={`Profile (${displayName})`}
              aria-label="Open profile"
              className={cn(
                "rounded-full p-0.5 transition cursor-pointer",
                activeRailTab === "profile" ? "ring-2 ring-[var(--cu-accent)]" : "hover:opacity-90"
              )}
            >
              <Avatar src={user?.avatar_url} name={displayName} size="sm" />
            </button>
          </div>
        </aside>

        {/* Main workspace content */}
        <div className="flex min-w-0 flex-1 flex-col overflow-hidden">
          <div className="flex min-h-0 flex-1 overflow-hidden">{children}</div>

          {/* Mobile bottom navigation */}
          {!mobileHideBottomNav && (
            <nav
              aria-label="Mobile Navigation"
              className="flex items-center justify-around border-t border-[var(--cu-border)] bg-[var(--cu-rail)] px-2 py-1.5 md:hidden"
            >
              {RAIL_ITEMS.map((item) => {
                const Icon = item.icon;
                const isActive = activeRailTab === item.id;
                return (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() => setActiveRailTab(item.id)}
                    className={cn(
                      "relative flex flex-col items-center gap-0.5 rounded-lg px-1 py-1 text-[11px] font-medium",
                      isActive ? "text-[var(--cu-accent)]" : "text-[var(--cu-text-muted)]"
                    )}
                  >
                    <Icon className="h-4 w-4" />
                    {item.id === "notifications" && unread > 0 && <span className="absolute -right-1 top-0 rounded-full bg-[var(--cu-accent)] px-1 text-xs text-white">{Math.min(unread,99)}</span>}
                    <span>{item.label}</span>
                  </button>
                );
              })}
              <button
                type="button"
                onClick={() => setActiveRailTab("settings")}
                className={cn(
                  "flex flex-col items-center gap-0.5 rounded-lg px-3 py-1 text-[11px] font-medium",
                  activeRailTab === "settings" ? "text-[var(--cu-accent)]" : "text-[var(--cu-text-muted)]"
                )}
              >
                <Settings className="h-4 w-4" />
                <span>Settings</span>
              </button>
            </nav>
          )}
        </div>
      </div>

      <ToastHost />
    </div>
  );
}
