import { useEffect, useRef, useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import { Loader2, ShieldAlert } from "lucide-react";
import { AuthLayout } from "../../../layouts/AuthLayout";
import { Button } from "../../../components/Button";
import { authService } from "../../../services/authService";
import {
  buildOAuthCallbackUrl,
  clearOAuthTempStorage,
  exchangeGoogleOAuthCallback,
} from "../../../services/supabaseOAuth";
import { useAuthStore } from "../../../store/authStore";
import { extractApiError } from "../../../lib/utils";

export function AuthCallbackPage() {
  const navigate = useNavigate();
  const setSession = useAuthStore((s) => s.setSession);
  const clearSession = useAuthStore((s) => s.clearSession);
  const handledRef = useRef(false);
  const [errorMsg, setErrorMsg] = useState("");

  useEffect(() => {
    if (handledRef.current) return;
    handledRef.current = true;

    const search = window.location.search;
    const hash = window.location.hash;
    // Immediately scrub single-use authorization code/errors from browser URL & history.
    window.history.replaceState({}, document.title, "/auth/callback");

    (async () => {
      try {
        let serverConfig = {};
        try {
          serverConfig = await authService.getOAuthConfig(buildOAuthCallbackUrl(window.location.origin));
        } catch {
          serverConfig = {};
        }

        const { session, user, nextPath } = await exchangeGoogleOAuthCallback({
          search,
          hash,
          serverConfig,
        });

        const completed = await authService.completeOAuth(session.access_token);
        const profile = completed?.data?.profile ?? null;
        const verifiedUser = completed?.data?.user ?? user;

        setSession({
          accessToken: session.access_token,
          refreshToken: session.refresh_token || null,
          user: verifiedUser,
          profile,
        });

        navigate(nextPath || "/app", { replace: true });
      } catch (err) {
        clearOAuthTempStorage();
        clearSession();
        setErrorMsg(extractApiError(err, err?.message || "Google sign-in failed. Please try again."));
      }
    })();
  }, [clearSession, navigate, setSession]);

  return (
    <AuthLayout
      title={errorMsg ? "Google sign-in failed" : "Completing sign-in"}
      subtitle={
        errorMsg
          ? "Your account was not signed in."
          : "Verifying your Google identity securely with CircleUp..."
      }
    >
      {errorMsg ? (
        <div className="space-y-4">
          <div
            role="alert"
            className="flex items-start gap-2.5 rounded-xl border border-[var(--cu-danger)]/30 bg-[var(--cu-danger)]/10 px-3.5 py-3 text-sm text-[var(--cu-danger)]"
          >
            <ShieldAlert className="mt-0.5 h-4 w-4 shrink-0" />
            <span>{errorMsg}</span>
          </div>
          <Link to="/login" className="block">
            <Button className="w-full">Back to sign in</Button>
          </Link>
        </div>
      ) : (
        <div className="flex flex-col items-center gap-3 py-6 text-center">
          <Loader2 className="h-7 w-7 animate-spin text-[var(--cu-accent)]" />
          <p className="text-sm text-[var(--cu-text-muted)]">One moment while we finish setting up your session...</p>
        </div>
      )}
    </AuthLayout>
  );
}
