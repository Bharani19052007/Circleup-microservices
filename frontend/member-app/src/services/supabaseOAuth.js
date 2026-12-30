import { createClient } from "@supabase/supabase-js";

export const OAUTH_PKCE_STORAGE_KEY = "circleup_oauth_pkce_v1";
export const OAUTH_NEXT_PATH_KEY = "circleup_oauth_next_v1";
export const OAUTH_META_KEY = "circleup_oauth_meta_v1";

export function getAccountAuthInfo(profile = null, authUser = null) {
  const providerSet = new Set();
  const addList = (list) => {
    if (!Array.isArray(list)) return;
    for (const item of list) {
      if (typeof item === "string" && item.trim()) {
        providerSet.add(item.trim().toLowerCase());
      }
    }
  };
  addList(profile?.auth_providers);
  addList(authUser?.app_metadata?.providers);
  if (typeof authUser?.app_metadata?.provider === "string" && authUser.app_metadata.provider.trim()) {
    providerSet.add(authUser.app_metadata.provider.trim().toLowerCase());
  }
  if (Array.isArray(authUser?.identities)) {
    for (const identity of authUser.identities) {
      if (typeof identity?.provider === "string" && identity.provider.trim()) {
        providerSet.add(identity.provider.trim().toLowerCase());
      }
    }
  }
  const providers = [...providerSet].sort();
  const hasGoogleLinked = providerSet.has("google");
  const hasPassword =
    typeof profile?.has_password === "boolean"
      ? profile.has_password
      : providerSet.size === 0
      ? true
      : providerSet.has("email");
  const isGoogleOnly = hasGoogleLinked && !hasPassword;
  return { providers, hasGoogleLinked, hasPassword, isGoogleOnly };
}

export function sanitizePostLoginPath(raw) {
  if (typeof raw !== "string") return "/app";
  const trimmed = raw.trim();
  if (!trimmed.startsWith("/") || trimmed.startsWith("//") || trimmed.includes("\\")) {
    return "/app";
  }
  try {
    const parsed = new URL(trimmed, "http://localhost");
    if (parsed.origin !== "http://localhost") return "/app";
    return `${parsed.pathname}${parsed.search}${parsed.hash}` || "/app";
  } catch {
    return "/app";
  }
}

export function buildOAuthCallbackUrl(origin) {
  if (typeof origin !== "string" || !origin.trim()) {
    throw new Error("Invalid application origin");
  }
  const parsed = new URL(origin.trim());
  if (parsed.protocol !== "https:" && parsed.protocol !== "http:") {
    throw new Error("Unsupported application protocol");
  }
  return `${parsed.origin}/auth/callback`;
}

export function createPkceSupabaseClient({ supabaseUrl, supabasePublishableKey, storage = undefined }) {
  if (!supabaseUrl || !supabasePublishableKey) {
    throw new Error("Google sign-in is not configured yet.");
  }
  return createClient(supabaseUrl, supabasePublishableKey, {
    auth: {
      flowType: "pkce",
      detectSessionInUrl: false,
      autoRefreshToken: false,
      persistSession: true,
      storageKey: OAUTH_PKCE_STORAGE_KEY,
      ...(storage ? { storage } : {}),
    },
  });
}

export function clearOAuthTempStorage(
  localStore = typeof window !== "undefined" ? window.localStorage : null,
  sessionStore = typeof window !== "undefined" ? window.sessionStorage : null
) {
  try {
    if (localStore) {
      localStore.removeItem(OAUTH_PKCE_STORAGE_KEY);
      localStore.removeItem(`${OAUTH_PKCE_STORAGE_KEY}-code-verifier`);
    }
  } catch {
    // Ignore storage cleanup errors
  }
  try {
    if (sessionStore) {
      sessionStore.removeItem(OAUTH_NEXT_PATH_KEY);
      sessionStore.removeItem(OAUTH_META_KEY);
    }
  } catch {
    // Ignore storage cleanup errors
  }
}

export function mapOAuthErrorMessage(errorCode, errorDescription = "") {
  const code = String(errorCode || "").toLowerCase();
  const desc = String(errorDescription || "").toLowerCase();
  if (code === "access_denied" || desc.includes("cancel") || desc.includes("denied")) {
    return "Google sign-in was cancelled. No account changes were made.";
  }
  if (code === "invalid_request" || desc.includes("redirect")) {
    return "Google sign-in callback URL is not authorized for this environment.";
  }
  if (desc.includes("expired") || desc.includes("verifier")) {
    return "Your Google sign-in attempt expired. Please try again.";
  }
  return "Google sign-in could not be completed. Please try again.";
}

export function resolveFrontendOAuthConfig(serverConfig = {}) {
  const envUrl = import.meta.env?.VITE_SUPABASE_URL?.trim();
  const envKey = import.meta.env?.VITE_SUPABASE_PUBLISHABLE_KEY?.trim();
  return {
    googleEnabled: Boolean(serverConfig?.googleEnabled),
    redirectUrl: serverConfig?.redirectUrl || "",
    supabaseUrl: (envUrl || serverConfig?.supabaseUrl || "").trim().replace(/\/+$/, ""),
    supabasePublishableKey: (envKey || serverConfig?.supabasePublishableKey || "").trim(),
  };
}

export async function initiateGoogleOAuth({ serverConfig, nextPath = "/app", createClientFn = createPkceSupabaseClient, redirectFn = (url) => window.location.assign(url) }) {
  const cfg = resolveFrontendOAuthConfig(serverConfig);
  if (!cfg.googleEnabled) {
    throw new Error("Google sign-in is not enabled on Supabase yet.");
  }
  if (!cfg.supabaseUrl || !cfg.supabasePublishableKey) {
    throw new Error("Google sign-in is missing Supabase public configuration.");
  }

  const redirectTo = buildOAuthCallbackUrl(window.location.origin);
  if (cfg.redirectUrl && new URL(cfg.redirectUrl).origin !== new URL(redirectTo).origin) {
    throw new Error("Callback URL origin does not match allowed OAuth configuration.");
  }

  const safeNext = sanitizePostLoginPath(nextPath);
  clearOAuthTempStorage();
  window.sessionStorage.setItem(OAUTH_NEXT_PATH_KEY, safeNext);
  window.sessionStorage.setItem(
    OAUTH_META_KEY,
    JSON.stringify({ supabaseUrl: cfg.supabaseUrl, supabasePublishableKey: cfg.supabasePublishableKey })
  );

  const client = createClientFn({
    supabaseUrl: cfg.supabaseUrl,
    supabasePublishableKey: cfg.supabasePublishableKey,
  });

  const { data, error } = await client.auth.signInWithOAuth({
    provider: "google",
    options: {
      redirectTo,
      skipBrowserRedirect: true,
      queryParams: {
        prompt: "select_account",
      },
    },
  });

  if (error || !data?.url) {
    clearOAuthTempStorage();
    throw new Error(error?.message || "Unable to start Google sign-in.");
  }

  const authOrigin = new URL(data.url).origin;
  const expectedOrigin = new URL(cfg.supabaseUrl).origin;
  if (authOrigin !== expectedOrigin) {
    clearOAuthTempStorage();
    throw new Error("Unexpected OAuth authorization endpoint.");
  }

  redirectFn(data.url);
  return data.url;
}

export async function exchangeGoogleOAuthCallback({
  search = "",
  hash = "",
  serverConfig = {},
  createClientFn = createPkceSupabaseClient,
}) {
  const hashParams = new URLSearchParams(String(hash || "").replace(/^#/, ""));
  if (hashParams.has("access_token") || hashParams.has("id_token")) {
    clearOAuthTempStorage();
    throw new Error("Insecure OAuth response format rejected. Please sign in again.");
  }

  const params = new URLSearchParams(String(search || "").replace(/^\?/, ""));
  const errCode = params.get("error") || hashParams.get("error");
  const errDesc = params.get("error_description") || hashParams.get("error_description") || "";
  if (errCode) {
    clearOAuthTempStorage();
    throw new Error(mapOAuthErrorMessage(errCode, errDesc));
  }

  const code = params.get("code")?.trim();
  if (!code) {
    clearOAuthTempStorage();
    throw new Error("Missing OAuth authorization code. Please try signing in again.");
  }

  let storedMeta = null;
  try {
    const raw = typeof window !== "undefined" ? window.sessionStorage.getItem(OAUTH_META_KEY) : null;
    if (raw) storedMeta = JSON.parse(raw);
  } catch {
    storedMeta = null;
  }

  const nextPath = sanitizePostLoginPath(
    typeof window !== "undefined" ? window.sessionStorage.getItem(OAUTH_NEXT_PATH_KEY) : "/app"
  );

  const cfg = resolveFrontendOAuthConfig({
    ...serverConfig,
    supabaseUrl: serverConfig?.supabaseUrl || storedMeta?.supabaseUrl,
    supabasePublishableKey: serverConfig?.supabasePublishableKey || storedMeta?.supabasePublishableKey,
  });

  if (!cfg.supabaseUrl || !cfg.supabasePublishableKey) {
    clearOAuthTempStorage();
    throw new Error("OAuth configuration could not be loaded.");
  }

  const client = createClientFn({
    supabaseUrl: cfg.supabaseUrl,
    supabasePublishableKey: cfg.supabasePublishableKey,
  });

  const { data, error } = await client.auth.exchangeCodeForSession(code);
  clearOAuthTempStorage();

  if (error || !data?.session?.access_token) {
    throw new Error(mapOAuthErrorMessage(error?.code, error?.message));
  }

  return {
    session: data.session,
    user: data.user,
    nextPath,
  };
}
