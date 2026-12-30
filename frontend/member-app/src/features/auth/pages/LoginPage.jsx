import { useState } from "react";
import { Link, useLocation, useNavigate } from "react-router-dom";
import { useForm } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { Eye, EyeOff, Loader2, LogIn } from "lucide-react";
import { AuthLayout } from "../../../layouts/AuthLayout";
import { Button } from "../../../components/Button";
import { ContinueWithGoogleButton } from "../components/ContinueWithGoogleButton";
import { loginSchema } from "../../../lib/validators";
import { authService } from "../../../services/authService";
import { useAuthStore } from "../../../store/authStore";
import { extractApiError } from "../../../lib/utils";

export function LoginPage() {
  const navigate = useNavigate();
  const location = useLocation();
  const setSession = useAuthStore((s) => s.setSession);
  const [showPassword, setShowPassword] = useState(false);
  const [serverError, setServerError] = useState("");

  const {
    register,
    handleSubmit,
    formState: { errors, isSubmitting },
  } = useForm({
    resolver: zodResolver(loginSchema),
    defaultValues: { email: "", password: "" },
  });

  const onSubmit = async (values) => {
    setServerError("");
    try {
      const res = await authService.login(values);
      const session = res?.data?.session;
      const user = res?.data?.user;
      if (!session?.access_token) {
        setServerError("Login succeeded cleanly, but no active session token was returned.");
        return;
      }

      setSession({
        accessToken: session.access_token,
        refreshToken: session.refresh_token || null,
        user,
      });

      try {
        const profile = await authService.getMe();
        setSession({ profile });
      } catch {
        // Profile query will retry inside Workspace if needed
      }

      const nextPath = location.state?.from || "/app";
      navigate(nextPath, { replace: true });
    } catch (err) {
      setServerError(extractApiError(err, "Unable to sign in. Check your credentials."));
    }
  };

  return (
    <AuthLayout title="Welcome back" subtitle="Sign in with your CircleUp account to continue.">
      <form onSubmit={handleSubmit(onSubmit)} className="space-y-4" noValidate>
        {serverError && (
          <div
            role="alert"
            className="rounded-xl border border-[var(--cu-danger)]/30 bg-[var(--cu-danger)]/10 px-3.5 py-2.5 text-sm text-[var(--cu-danger)]"
          >
            {serverError}
          </div>
        )}

        <div>
          <label htmlFor="login-email" className="mb-1.5 block text-sm font-medium text-[var(--cu-text)]">
            Email address
          </label>
          <input
            id="login-email"
            type="email"
            autoComplete="email"
            placeholder="you@example.com"
            {...register("email")}
            className="w-full rounded-xl border border-[var(--cu-border)] bg-[var(--cu-surface-elevated)] px-3.5 py-2.5 text-sm text-[var(--cu-text)] outline-none transition focus:border-[var(--cu-accent)] focus:ring-2 focus:ring-[var(--cu-accent)]/20"
          />
          {errors.email && <p className="mt-1 text-xs text-[var(--cu-danger)]">{errors.email.message}</p>}
        </div>

        <div>
          <div className="mb-1.5 flex items-center justify-between">
            <label htmlFor="login-password" className="block text-sm font-medium text-[var(--cu-text)]">
              Password
            </label>
            <Link to="/forgot-password" className="text-xs font-medium text-[var(--cu-accent)] hover:underline">
              Forgot password?
            </Link>
          </div>
          <div className="relative">
            <input
              id="login-password"
              type={showPassword ? "text" : "password"}
              autoComplete="current-password"
              placeholder="Enter your password"
              {...register("password")}
              className="w-full rounded-xl border border-[var(--cu-border)] bg-[var(--cu-surface-elevated)] py-2.5 pl-3.5 pr-10 text-sm text-[var(--cu-text)] outline-none transition focus:border-[var(--cu-accent)] focus:ring-2 focus:ring-[var(--cu-accent)]/20"
            />
            <button
              type="button"
              onClick={() => setShowPassword((v) => !v)}
              aria-label={showPassword ? "Hide password" : "Show password"}
              className="absolute right-3 top-1/2 -translate-y-1/2 text-[var(--cu-text-subtle)] hover:text-[var(--cu-text)]"
            >
              {showPassword ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
            </button>
          </div>
          {errors.password && <p className="mt-1 text-xs text-[var(--cu-danger)]">{errors.password.message}</p>}
        </div>

        <Button type="submit" disabled={isSubmitting} className="w-full py-2.5">
          {isSubmitting ? <Loader2 className="h-4 w-4 animate-spin" /> : <LogIn className="h-4 w-4" />}
          {isSubmitting ? "Signing in..." : "Sign in"}
        </Button>

        <div className="flex items-center gap-3 py-1">
          <span className="h-px flex-1 bg-[var(--cu-border)]" />
          <span className="text-xs font-medium text-[var(--cu-text-subtle)]">or continue with</span>
          <span className="h-px flex-1 bg-[var(--cu-border)]" />
        </div>

        <ContinueWithGoogleButton nextPath={location.state?.from || "/app"} onError={setServerError} />

        <p className="pt-2 text-center text-sm text-[var(--cu-text-muted)]">
          New to CircleUp?{" "}
          <Link to="/register" className="font-semibold text-[var(--cu-accent)] hover:underline">
            Create an account
          </Link>
        </p>
      </form>
    </AuthLayout>
  );
}
