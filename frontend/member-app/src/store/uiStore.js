import { create } from "zustand";

const UI_STORAGE_KEY = "circleup_ui_prefs_v1";

function loadPrefs() {
  try {
    const raw = localStorage.getItem(UI_STORAGE_KEY);
    const parsed = raw ? JSON.parse(raw) : {};
    return {
      theme: parsed?.theme === "dark" || parsed?.theme === "light" ? parsed.theme : "light",
      privacy: {
        showOnlineStatus: parsed?.privacy?.showOnlineStatus ?? true,
        readReceiptsPreview: parsed?.privacy?.readReceiptsPreview ?? true,
      },
      notifications: {
        desktopAlerts: parsed?.notifications?.desktopAlerts ?? true,
        messageSounds: parsed?.notifications?.messageSounds ?? false,
      },
    };
  } catch {
    return {
      theme: "light",
      privacy: { showOnlineStatus: true, readReceiptsPreview: true },
      notifications: { desktopAlerts: true, messageSounds: false },
    };
  }
}

function savePrefs(state) {
  try {
    localStorage.setItem(
      UI_STORAGE_KEY,
      JSON.stringify({
        theme: state.theme,
        privacy: state.privacy,
        notifications: state.notifications,
      })
    );
  } catch {
    // Ignore storage errors
  }
}

let toastSeq = 0;
const initialPrefs = loadPrefs();

export const useUiStore = create((set) => ({
  theme: initialPrefs.theme,
  privacy: initialPrefs.privacy,
  notifications: initialPrefs.notifications,
  activeRailTab: "chats", // chats | invitations | media | location | profile | settings
  activeChatId: null,
  drawerTab: null, // null | info | media | location
  toasts: [],

  setTheme: (theme) =>
    set((prev) => {
      const next = { ...prev, theme };
      savePrefs(next);
      return next;
    }),

  toggleTheme: () =>
    set((prev) => {
      const nextTheme = prev.theme === "dark" ? "light" : "dark";
      const next = { ...prev, theme: nextTheme };
      savePrefs(next);
      return next;
    }),

  updatePrivacy: (patch) =>
    set((prev) => {
      const next = { ...prev, privacy: { ...prev.privacy, ...patch } };
      savePrefs(next);
      return next;
    }),

  updateNotifications: (patch) =>
    set((prev) => {
      const next = { ...prev, notifications: { ...prev.notifications, ...patch } };
      savePrefs(next);
      return next;
    }),

  setActiveRailTab: (activeRailTab) => set({ activeRailTab }),
  setActiveChatId: (activeChatId) => set({ activeChatId }),
  setDrawerTab: (drawerTab) => set({ drawerTab }),

  pushToast: ({ title, description = "", tone = "info" }) => {
    const id = ++toastSeq;
    set((prev) => ({
      toasts: [...prev.toasts, { id, title, description, tone }],
    }));
    setTimeout(() => {
      set((prev) => ({
        toasts: prev.toasts.filter((t) => t.id !== id),
      }));
    }, 4200);
  },

  dismissToast: (id) =>
    set((prev) => ({
      toasts: prev.toasts.filter((t) => t.id !== id),
    })),
}));
