import { create } from "zustand";

const STORAGE_KEY = "circleup_member_session_v1";

function loadInitialSession() {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return { accessToken: null, refreshToken: null, user: null, profile: null };
    const parsed = JSON.parse(raw);
    return {
      accessToken: typeof parsed?.accessToken === "string" ? parsed.accessToken : null,
      refreshToken: typeof parsed?.refreshToken === "string" ? parsed.refreshToken : null,
      user: parsed?.user ?? null,
      profile: parsed?.profile ?? null,
    };
  } catch {
    return { accessToken: null, refreshToken: null, user: null, profile: null };
  }
}

function persistSession(state) {
  try {
    if (!state.accessToken) {
      localStorage.removeItem(STORAGE_KEY);
      return;
    }
    localStorage.setItem(
      STORAGE_KEY,
      JSON.stringify({
        accessToken: state.accessToken,
        refreshToken: state.refreshToken,
        user: state.user,
        profile: state.profile,
      })
    );
  } catch {
    // Ignore storage quota errors
  }
}

const initial = loadInitialSession();

export const useAuthStore = create((set) => ({
  accessToken: initial.accessToken,
  refreshToken: initial.refreshToken,
  user: initial.user,
  profile: initial.profile,

  setSession: ({ accessToken, refreshToken, user, profile }) =>
    set((prev) => {
      const next = {
        accessToken: accessToken ?? prev.accessToken,
        refreshToken: refreshToken ?? prev.refreshToken,
        user: user ?? prev.user,
        profile: profile !== undefined ? profile : prev.profile,
      };
      persistSession(next);
      return next;
    }),

  setProfile: (profile) =>
    set((prev) => {
      const next = { ...prev, profile };
      persistSession(next);
      return next;
    }),

  clearSession: () => {
    try {
      localStorage.removeItem(STORAGE_KEY);
    } catch {
      // Ignore storage errors
    }
    set({
      accessToken: null,
      refreshToken: null,
      user: null,
      profile: null,
    });
  },
}));
