import { useEffect, useState } from "react";
import { Loader2 } from "lucide-react";
import { authService } from "../../../services/authService";
import { buildOAuthCallbackUrl, initiateGoogleOAuth } from "../../../services/supabaseOAuth";

function GoogleGlyph({ className = "h-4 w-4" }) {
  return (
    <svg className={className} viewBox="0 0 24 24" aria-hidden="true">
      <path
        fill="#4285F4"
        d="M22.56 12.25c0-.78-.07-1.53-.2-2.25H12v4.26h5.92c-.26 1.37-1.04 2.53-2.21 3.31v2.77h3.57c2.08-1.92 3.28-4.74 3.28-8.09z"
      />
      <path
        fill="#34A853"
        d="M12 23c2.97 0 5.46-.98 7.28-2.66l-3.57-2.77c-.98.66-2.23 1.06-3.71 1.06-2.86 0-5.29-1.93-6.16-4.53H2.18v2.84C3.99 20.53 7.7 23 12 23z"
      />
      <path
        fill="#FBBC05"
        d="M5.84 14.09c-.22-.66-.35-1.36-.35-2.09s.13-1.43.35-2.09V7.07H2.18C1.43 8.55 1 10.22 1 12s.43 3.45 1.18 4.93l2.85-2.22.81-.62z"
      />
      <path
        fill="#EA4335"
        d="M12 5.38c1.62 0 3.06.56 4.21 1.64l3.15-3.15C17.45 2.09 14.97 1 12 1 7.7 1 3.99 3.47 2.18 7.07l3.66 2.84c.87-2.6 3.3-4.53 6.16-4.53z"
      />
    </svg>
  );
}

export function ContinueWithGoogleButton({ nextPath = "/app", onError }) {
  const [config, setConfig] = useState(null);
  const [loadingConfig, setLoadingConfig] = useState(true);
  const [redirecting, setRedirecting] = useState(false);

  useEffect(() => {
    let active = true;
    const redirectTo = buildOAuthCallbackUrl(window.location.origin);
    authService
      .getOAuthConfig(redirectTo)
      .then((data) => {
        if (active) setConfig(data);
      })
      .catch(() => {
        if (active) setConfig({ googleEnabled: false });
      })
      .finally(() => {
        if (active) setLoadingConfig(false);
      });
    return () => {
      active = false;
    };
  }, []);

  const handleClick = async () => {
    onError?.("");
    setRedirecting(true);
    try {
      await initiateGoogleOAuth({ serverConfig: config, nextPath });
    } catch (err) {
      setRedirecting(false);
      onError?.(err?.message || "Unable to start Google sign-in.");
    }
  };

  const disabled = loadingConfig || redirecting || !config?.googleEnabled;

  return (
    <div className="space-y-2">
      <button
        type="button"
        onClick={handleClick}
        disabled={disabled}
        className="flex w-full cursor-pointer items-center justify-center gap-2.5 rounded-xl border border-[var(--cu-border)] bg-[var(--cu-surface-elevated)] px-3.5 py-2.5 text-sm font-medium text-[var(--cu-text)] transition hover:bg-[var(--cu-surface-hover)] disabled:cursor-not-allowed disabled:opacity-60"
      >
        {redirecting ? <Loader2 className="h-4 w-4 animate-spin" /> : <GoogleGlyph />}
        <span>
          {redirecting
            ? "Redirecting to Google..."
            : loadingConfig
            ? "Checking Google sign-in..."
            : "Continue with Google"}
        </span>
      </button>

      {!loadingConfig && !config?.googleEnabled && (
        <p className="text-center text-[11px] text-[var(--cu-text-subtle)]">
          Google sign-in requires enabling the Google provider in Supabase Auth.
        </p>
      )}
    </div>
  );
}
