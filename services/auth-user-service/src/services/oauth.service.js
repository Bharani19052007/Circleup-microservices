import supabase from "../config/supabase.js";
import { AppError, isValidUuid, normalizeUuid } from "../utils/errors.js";

const EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const MAX_EMAIL_LENGTH = 254;
const MAX_NAME_LENGTH = 120;
const MAX_AVATAR_LENGTH = 2048;
const CALLBACK_PATH = "/auth/callback";
const CONFIG_CACHE_TTL_MS = 60_000;
const DEFAULT_CONFIG_TIMEOUT_MS = 10_000;

let cachedProviderState = { fetchedAt: 0, url: "", googleEnabled: false };

const normalizeOrigin = (rawUrl, { isProd = false } = {}) => {
    if (typeof rawUrl !== "string" || !rawUrl.trim()) {
        return null;
    }
    let parsed;
    try {
        parsed = new URL(rawUrl.trim());
    } catch {
        return null;
    }
    if (parsed.username || parsed.password) {
        return null;
    }
    const isLoopback = parsed.hostname === "localhost" || parsed.hostname === "127.0.0.1";
    if (isProd && parsed.protocol !== "https:" && !isLoopback) {
        return null;
    }
    if (parsed.protocol !== "https:" && parsed.protocol !== "http:") {
        return null;
    }
    return parsed.origin;
};

export function parseAllowedRedirectOrigins(env = process.env) {
    const isProd = (env.NODE_ENV || "").trim().toLowerCase() === "production";
    const origins = new Set();

    const rawCandidates = [
        ...(env.OAUTH_ALLOWED_REDIRECT_URLS || "").split(","),
        env.OAUTH_REDIRECT_URL || "",
        env.FRONTEND_ORIGIN || "",
        ...(env.CORS_ORIGIN || "").split(",")
    ];

    for (const item of rawCandidates) {
        const origin = normalizeOrigin(item, { isProd });
        if (origin) origins.add(origin);
    }

    if (origins.size === 0 && !isProd) {
        origins.add("http://localhost:5173");
        origins.add("http://127.0.0.1:5173");
    }

    return origins;
}

export function validateOAuthRedirectUrl(candidate, env = process.env) {
    const isProd = (env.NODE_ENV || "").trim().toLowerCase() === "production";
    const allowedOrigins = parseAllowedRedirectOrigins(env);

    const explicitDefault = (env.OAUTH_REDIRECT_URL || "").trim();
    const fallbackOrigin = [...allowedOrigins][0] || (isProd ? "" : "http://localhost:5173");
    const targetRaw = typeof candidate === "string" && candidate.trim()
        ? candidate.trim()
        : (explicitDefault || (fallbackOrigin ? `${fallbackOrigin}${CALLBACK_PATH}` : ""));

    if (!targetRaw) {
        throw new AppError(500, "CONFIG_ERROR", "OAuth redirect URL is not configured");
    }

    let parsed;
    try {
        parsed = new URL(targetRaw);
    } catch {
        throw new AppError(400, "INVALID_REDIRECT_URL", "Invalid OAuth redirect URL");
    }

    if (parsed.username || parsed.password || parsed.hash || parsed.search) {
        throw new AppError(400, "INVALID_REDIRECT_URL", "OAuth redirect URL must not contain credentials, query parameters, or fragments");
    }

    const isLoopback = parsed.hostname === "localhost" || parsed.hostname === "127.0.0.1";
    if (isProd && parsed.protocol !== "https:" && !isLoopback) {
        throw new AppError(400, "INVALID_REDIRECT_URL", "OAuth redirect URL must use HTTPS in production");
    }
    if (parsed.protocol !== "https:" && parsed.protocol !== "http:") {
        throw new AppError(400, "INVALID_REDIRECT_URL", "Invalid OAuth redirect URL protocol");
    }
    if (!allowedOrigins.has(parsed.origin)) {
        throw new AppError(400, "INVALID_REDIRECT_URL", "OAuth redirect origin is not allowed");
    }
    if (parsed.pathname !== CALLBACK_PATH) {
        throw new AppError(400, "INVALID_REDIRECT_URL", `OAuth redirect path must be ${CALLBACK_PATH}`);
    }

    return `${parsed.origin}${CALLBACK_PATH}`;
}

export function sanitizeHttpsAvatarUrl(raw) {
    if (typeof raw !== "string") return null;
    const trimmed = raw.trim();
    if (!trimmed || trimmed.length > MAX_AVATAR_LENGTH) return null;
    try {
        const parsed = new URL(trimmed);
        if (parsed.protocol !== "https:" || parsed.username || parsed.password) {
            return null;
        }
        return parsed.toString();
    } catch {
        return null;
    }
}

export function sanitizeDisplayName(raw) {
    if (typeof raw !== "string") return null;
    const trimmed = raw.trim().slice(0, MAX_NAME_LENGTH);
    return trimmed || null;
}

export function extractAuthProviders(user) {
    const providers = new Set();
    if (Array.isArray(user?.identities)) {
        for (const id of user.identities) {
            if (typeof id?.provider === "string" && id.provider.trim()) {
                providers.add(id.provider.trim().toLowerCase());
            }
        }
    }
    if (Array.isArray(user?.app_metadata?.providers)) {
        for (const p of user.app_metadata.providers) {
            if (typeof p === "string" && p.trim()) {
                providers.add(p.trim().toLowerCase());
            }
        }
    }
    if (typeof user?.app_metadata?.provider === "string" && user.app_metadata.provider.trim()) {
        providers.add(user.app_metadata.provider.trim().toLowerCase());
    }
    return [...providers].sort();
}

export function hasPasswordProvider(user) {
    return extractAuthProviders(user).includes("email");
}

export function resetOAuthConfigCache() {
    cachedProviderState = { fetchedAt: 0, url: "", googleEnabled: false };
}

export async function getOAuthPublicConfig({
    env = process.env,
    fetchImpl = fetch,
    redirectTo = undefined,
    skipCache = false,
    timeoutMs = DEFAULT_CONFIG_TIMEOUT_MS
} = {}) {
    const supabaseUrl = (env.SUPABASE_URL || "").trim().replace(/\/+$/, "");
    const supabasePublishableKey = (env.SUPABASE_PUBLISHABLE_KEY || "").trim();
    const resolvedRedirectUrl = validateOAuthRedirectUrl(redirectTo, env);
    const allowedRedirectOrigins = [...parseAllowedRedirectOrigins(env)];

    let googleEnabled = false;
    const now = Date.now();
    if (supabaseUrl && supabasePublishableKey) {
        if (!skipCache && cachedProviderState.url === supabaseUrl && now - cachedProviderState.fetchedAt < CONFIG_CACHE_TTL_MS) {
            googleEnabled = cachedProviderState.googleEnabled;
        } else {
            let fetchedOk = false;
            try {
                const res = await fetchImpl(`${supabaseUrl}/auth/v1/settings`, {
                    headers: { apikey: supabasePublishableKey },
                    signal: AbortSignal.timeout(timeoutMs)
                });
                if (res.ok) {
                    const body = await res.json();
                    if (body && typeof body === "object") {
                        googleEnabled = body?.external?.google === true;
                        fetchedOk = true;
                    }
                }
            } catch {
                googleEnabled = false;
            }
            // Cache only successful upstream responses; transient timeouts or non-OK
            // responses must fail closed for this call without poisoning the 60s cache.
            if (fetchedOk) {
                cachedProviderState = { fetchedAt: now, url: supabaseUrl, googleEnabled };
            } else if (cachedProviderState.url === supabaseUrl) {
                resetOAuthConfigCache();
            }
        }
    }

    return {
        googleEnabled,
        redirectUrl: resolvedRedirectUrl,
        allowedRedirectOrigins,
        supabaseUrl,
        supabasePublishableKey
    };
}

const PROFILE_COLUMNS = "id,email,role,status,full_name,username,bio,avatar_url,created_at";

async function safeLocalSignOut(dbClient, accessToken) {
    try {
        if (typeof dbClient?.auth?.admin?.signOut === "function") {
            await dbClient.auth.admin.signOut(accessToken, "local");
        }
    } catch {
        // Best-effort revocation; caller still receives 403.
    }
}

export async function completeGoogleOAuthLogin(accessToken, deps = {}) {
    const dbClient = deps.dbClient ?? supabase;
    if (typeof accessToken !== "string" || !accessToken.trim()) {
        throw new AppError(401, "INVALID_TOKEN", "Access token is required");
    }
    const token = accessToken.trim();

    const { data: authData, error: authError } = await dbClient.auth.getUser(token);
    if (authError || !authData?.user) {
        if (authError?.code === "user_banned") {
            throw new AppError(403, "ACCOUNT_SUSPENDED", "Account is suspended");
        }
        throw new AppError(401, "UNAUTHORIZED", "Invalid or expired authentication token");
    }

    const user = authData.user;
    if (!isValidUuid(user.id)) {
        throw new AppError(401, "UNAUTHORIZED", "Invalid authenticated user identity");
    }
    const userId = normalizeUuid(user.id);

    const providers = extractAuthProviders(user);
    if (!providers.includes("google")) {
        throw new AppError(403, "OAUTH_PROVIDER_REQUIRED", "A verified Google identity is required");
    }

    const googleIdentity = Array.isArray(user.identities)
        ? user.identities.find((i) => String(i?.provider || "").toLowerCase() === "google")
        : null;

    const rawEmail = typeof user.email === "string"
        ? user.email
        : (typeof googleIdentity?.identity_data?.email === "string" ? googleIdentity.identity_data.email : "");
    const email = rawEmail.trim().toLowerCase();
    if (!email || email.length > MAX_EMAIL_LENGTH || !EMAIL_REGEX.test(email)) {
        throw new AppError(403, "EMAIL_NOT_VERIFIED", "A verified Google email address is required");
    }

    const emailVerified = Boolean(
        user.email_confirmed_at ||
        user.confirmed_at ||
        googleIdentity?.identity_data?.email_verified === true
    );
    if (!emailVerified) {
        await safeLocalSignOut(dbClient, token);
        throw new AppError(403, "EMAIL_NOT_VERIFIED", "Google email address is not verified");
    }

    const fullName = sanitizeDisplayName(
        googleIdentity?.identity_data?.full_name ??
        googleIdentity?.identity_data?.name ??
        user.user_metadata?.full_name ??
        user.user_metadata?.name
    );
    const avatarUrl = sanitizeHttpsAvatarUrl(
        googleIdentity?.identity_data?.avatar_url ??
        googleIdentity?.identity_data?.picture ??
        user.user_metadata?.avatar_url ??
        user.user_metadata?.picture
    );

    // Block unsafe cross-account email collision (never auto-merge two distinct profile IDs).
    const escapedEmail = email.replace(/[\\%_]/g, "\\$&");
    const { data: emailConflict, error: conflictErr } = await dbClient
        .from("profiles")
        .select("id,email")
        .ilike("email", escapedEmail)
        .neq("id", userId)
        .limit(5);

    if (conflictErr) {
        throw conflictErr;
    }
    const exactConflict = (Array.isArray(emailConflict) ? emailConflict : []).find(
        (row) => typeof row?.email === "string" && row.email.trim().toLowerCase() === email
    );
    if (exactConflict?.id) {
        await safeLocalSignOut(dbClient, token);
        throw new AppError(
            409,
            "IDENTITY_CONFLICT",
            "An account with this email already exists with a different identity"
        );
    }

    const { data: existingProfile, error: profileErr } = await dbClient
        .from("profiles")
        .select(PROFILE_COLUMNS)
        .eq("id", userId)
        .maybeSingle();

    if (profileErr) {
        throw profileErr;
    }

    if (existingProfile) {
        if (existingProfile.status === "suspended") {
            await safeLocalSignOut(dbClient, token);
            throw new AppError(403, "ACCOUNT_SUSPENDED", "Account is suspended");
        }
        if (existingProfile.status === "deleted") {
            await safeLocalSignOut(dbClient, token);
            throw new AppError(403, "ACCOUNT_DELETED", "Account is deleted");
        }

        // Safely backfill missing display name/avatar without overwriting existing values or role/status.
        const backfill = {};
        if (!existingProfile.full_name?.trim() && fullName) {
            backfill.full_name = fullName;
        }
        if (!existingProfile.avatar_url?.trim() && avatarUrl) {
            backfill.avatar_url = avatarUrl;
        }
        if (!existingProfile.email?.trim() && email) {
            backfill.email = email;
        }

        let finalProfile = existingProfile;
        if (Object.keys(backfill).length > 0) {
            const { data: updated, error: updateErr } = await dbClient
                .from("profiles")
                .update(backfill)
                .eq("id", userId)
                .select(PROFILE_COLUMNS)
                .single();
            if (updateErr) {
                throw updateErr;
            }
            finalProfile = updated;
        }

        return {
            user,
            profile: finalProfile,
            auth_providers: providers,
            has_password: providers.includes("email"),
            is_new_user: false
        };
    }

    // First-time Google user fallback provisioning (hardcoded server-side non-admin role).
    const insertPayload = {
        id: userId,
        email,
        role: "user",
        status: "active",
        full_name: fullName,
        avatar_url: avatarUrl
    };

    const { data: created, error: insertErr } = await dbClient
        .from("profiles")
        .insert(insertPayload)
        .select(PROFILE_COLUMNS)
        .single();

    if (insertErr) {
        // Handle concurrent duplicate callback race idempotently.
        if (insertErr.code === "23505") {
            const { data: racedProfile, error: reReadErr } = await dbClient
                .from("profiles")
                .select(PROFILE_COLUMNS)
                .eq("id", userId)
                .maybeSingle();
            if (reReadErr) throw reReadErr;
            if (!racedProfile) {
                await safeLocalSignOut(dbClient, token);
                throw new AppError(409, "IDENTITY_CONFLICT", "An account with this email already exists");
            }
            if (racedProfile.status === "suspended") {
                await safeLocalSignOut(dbClient, token);
                throw new AppError(403, "ACCOUNT_SUSPENDED", "Account is suspended");
            }
            if (racedProfile.status === "deleted") {
                await safeLocalSignOut(dbClient, token);
                throw new AppError(403, "ACCOUNT_DELETED", "Account is deleted");
            }
            return {
                user,
                profile: racedProfile,
                auth_providers: providers,
                has_password: providers.includes("email"),
                is_new_user: false
            };
        }
        throw insertErr;
    }

    return {
        user,
        profile: created,
        auth_providers: providers,
        has_password: providers.includes("email"),
        is_new_user: true
    };
}
