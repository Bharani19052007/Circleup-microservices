import { useState } from "react";
import { useNavigate } from "react-router-dom";
import { useQueryClient } from "@tanstack/react-query";
import { Bell, LogOut, Moon, Shield, Sun, Trash2, UserX } from "lucide-react";
import { Button } from "../../../components/Button";
import { useTheme } from "../../../hooks/useTheme";
import { useUiStore } from "../../../store/uiStore";
import { useAuthStore } from "../../../store/authStore";
import { authService } from "../../../services/authService";
import { unbindDevice } from "../../notifications/unbind";
import { extractApiError } from "../../../lib/utils";

export function SettingsView() {
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const { theme, setTheme } = useTheme();
  const privacy = useUiStore((s) => s.privacy);
  const notifications = useUiStore((s) => s.notifications);
  const updatePrivacy = useUiStore((s) => s.updatePrivacy);
  const updateNotifications = useUiStore((s) => s.updateNotifications);
  const pushToast = useUiStore((s) => s.pushToast);
  const clearSession = useAuthStore((s) => s.clearSession);

  const [busyAction, setBusyAction] = useState("");

  const handleLogout = async () => {
    setBusyAction("logout");
    try {
      const { user, accessToken } = useAuthStore.getState();
      const removed = await unbindDevice({
        base: import.meta.env.VITE_NOTIFICATION_URL, userId: user?.id, token: accessToken,
        storage: window.localStorage, worker: navigator.serviceWorker, request: window.fetch.bind(window),
      }).catch(() => false);
      if (!removed) pushToast({ type: "error", message: "Browser notification removal could not be confirmed." });
      await authService.logout();
    } catch {
      // Clear local session regardless if token already expired
    } finally {
      clearSession();
      queryClient.clear();
      navigate("/login", { replace: true });
      setBusyAction("");
    }
  };

  const handleSuspendAccount = async () => {
    if (!window.confirm("Suspend your account? Active location sharing will stop and an admin must reactivate it.")) {
      return;
    }
    setBusyAction("suspend");
    try {
      await authService.suspendOwnAccount();
      clearSession();
      queryClient.clear();
      pushToast({ title: "Account suspended", tone: "info" });
      navigate("/login", { replace: true });
    } catch (err) {
      pushToast({ title: "Suspension failed", description: extractApiError(err), tone: "error" });
    } finally {
      setBusyAction("");
    }
  };

  const handleDeleteAccount = async () => {
    if (!window.confirm("Permanently delete your CircleUp account and data? This cannot be undone.")) {
      return;
    }
    setBusyAction("delete");
    try {
      await authService.deleteOwnAccount();
      clearSession();
      queryClient.clear();
      pushToast({ title: "Account deleted", tone: "info" });
      navigate("/register", { replace: true });
    } catch (err) {
      pushToast({ title: "Deletion failed", description: extractApiError(err), tone: "error" });
    } finally {
      setBusyAction("");
    }
  };

  return (
    <div className="cu-scroll flex-1 overflow-y-auto p-6">
      <div className="mx-auto max-w-2xl space-y-6">
        <div>
          <h2 className="text-xl font-bold text-[var(--cu-text)]">Settings</h2>
          <p className="text-sm text-[var(--cu-text-muted)]">
            Customize appearance, local privacy preferences, notifications, and account lifecycle.
          </p>
        </div>

        {/* Theme */}
        <section className="rounded-2xl border border-[var(--cu-border)] bg-[var(--cu-surface)] p-5 shadow-xs">
          <h3 className="text-sm font-bold text-[var(--cu-text)]">Theme</h3>
          <div className="mt-3 grid grid-cols-2 gap-3">
            <button
              type="button"
              onClick={() => setTheme("light")}
              className={`flex items-center gap-2.5 rounded-xl border p-3 text-sm font-medium transition cursor-pointer ${
                theme === "light"
                  ? "border-[var(--cu-accent)] bg-[var(--cu-accent-soft)] text-[var(--cu-accent)]"
                  : "border-[var(--cu-border)] bg-[var(--cu-surface-elevated)] text-[var(--cu-text)]"
              }`}
            >
              <Sun className="h-4 w-4" />
              Light Jade
            </button>
            <button
              type="button"
              onClick={() => setTheme("dark")}
              className={`flex items-center gap-2.5 rounded-xl border p-3 text-sm font-medium transition cursor-pointer ${
                theme === "dark"
                  ? "border-[var(--cu-accent)] bg-[var(--cu-accent-soft)] text-[var(--cu-accent)]"
                  : "border-[var(--cu-border)] bg-[var(--cu-surface-elevated)] text-[var(--cu-text)]"
              }`}
            >
              <Moon className="h-4 w-4" />
              Dark Forest
            </button>
          </div>
        </section>

        {/* Privacy */}
        <section className="rounded-2xl border border-[var(--cu-border)] bg-[var(--cu-surface)] p-5 shadow-xs space-y-3">
          <h3 className="flex items-center gap-2 text-sm font-bold text-[var(--cu-text)]">
            <Shield className="h-4 w-4 text-[var(--cu-accent)]" />
            Privacy Preferences (Browser)
          </h3>

          <label className="flex items-center justify-between gap-3 text-sm text-[var(--cu-text)] cursor-pointer">
            <span>Show online indicator in preview chats</span>
            <input
              type="checkbox"
              checked={privacy.showOnlineStatus}
              onChange={(e) => updatePrivacy({ showOnlineStatus: e.target.checked })}
              className="h-4 w-4 accent-[var(--cu-accent)]"
            />
          </label>

          <label className="flex items-center justify-between gap-3 text-sm text-[var(--cu-text)] cursor-pointer">
            <span>Show attachment delivery badges</span>
            <input
              type="checkbox"
              checked={privacy.readReceiptsPreview}
              onChange={(e) => updatePrivacy({ readReceiptsPreview: e.target.checked })}
              className="h-4 w-4 accent-[var(--cu-accent)]"
            />
          </label>
        </section>

        {/* Notifications */}
        <section className="rounded-2xl border border-[var(--cu-border)] bg-[var(--cu-surface)] p-5 shadow-xs space-y-3">
          <h3 className="flex items-center gap-2 text-sm font-bold text-[var(--cu-text)]">
            <Bell className="h-4 w-4 text-[var(--cu-accent)]" />
            Notification Preferences
          </h3>

          <label className="flex items-center justify-between gap-3 text-sm text-[var(--cu-text)] cursor-pointer">
            <span>In-app action toasts &amp; alerts</span>
            <input
              type="checkbox"
              checked={notifications.desktopAlerts}
              onChange={(e) => updateNotifications({ desktopAlerts: e.target.checked })}
              className="h-4 w-4 accent-[var(--cu-accent)]"
            />
          </label>

          <label className="flex items-center justify-between gap-3 text-sm text-[var(--cu-text)] cursor-pointer">
            <span>Subtle notification chime</span>
            <input
              type="checkbox"
              checked={notifications.messageSounds}
              onChange={(e) => updateNotifications({ messageSounds: e.target.checked })}
              className="h-4 w-4 accent-[var(--cu-accent)]"
            />
          </label>
        </section>

        {/* Session & Account Lifecycle */}
        <section className="rounded-2xl border border-[var(--cu-border)] bg-[var(--cu-surface)] p-5 shadow-xs space-y-3">
          <h3 className="text-sm font-bold text-[var(--cu-text)]">Session &amp; Account</h3>
          <div className="flex flex-wrap gap-2.5">
            <Button variant="secondary" onClick={handleLogout} disabled={busyAction === "logout"}>
              <LogOut className="h-4 w-4" />
              Sign out
            </Button>
            <Button variant="danger" onClick={handleSuspendAccount} disabled={Boolean(busyAction)}>
              <UserX className="h-4 w-4" />
              Suspend account
            </Button>
            <Button variant="danger" onClick={handleDeleteAccount} disabled={Boolean(busyAction)}>
              <Trash2 className="h-4 w-4" />
              Delete account
            </Button>
          </div>
        </section>
      </div>
    </div>
  );
}
