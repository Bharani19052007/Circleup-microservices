import { useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import { useForm } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { CheckCircle2, Eye, EyeOff, Loader2, UserPlus } from "lucide-react";
import { AuthLayout } from "../../../layouts/AuthLayout";
import { Button } from "../../../components/Button";
import { ContinueWithGoogleButton } from "../components/ContinueWithGoogleButton";
import { registerSchema } from "../../../lib/validators";
import { authService } from "../../../services/authService";
import { useAuthStore } from "../../../store/authStore";
import { extractApiError } from "../../../lib/utils";

export function RegisterPage() {
  const navigate = useNavigate();
  const setSession = useAuthStore((s) => s.setSession);
  const [showPassword, setShowPassword] = useState(false);
  const [serverError, setServerError] = useState("");
  const [confirmationSent, setConfirmationSent] = useState(false);

  const {
    register,
    handleSubmit,
    formState: { errors, isSubmitting },
  } = useForm({
    resolver: zodResolver(registerSchema),
    defaultValues: { email: "", password: "", confirmPassword: "" },
  });

  const onSubmit = async (values) => {
    setServerError("");
    setConfirmationSent(false);
    try {
      const res = await authService.register({
        email: values.email,
        password: values.password,
      });
      const session = res?.data?.session;
      const user = res?.data?.user;

      if (session?.access_token) {
        setSession({
          accessToken: session.access_token,
          refreshToken: session.refresh_token || null,
          user,
        });
        navigate("/app", { replace: true });
        return;
      }

      if (Array.isArray(user?.identities) && user.identities.length === 0) {
        setServerError("An account with this email is already registered.");
        return;
      }

      setConfirmationSent(true);
    } catch (err) {
      setServerError(extractApiError(err, "Registration failed. Please verify your details."));
    }
  };

  return (
    <AuthLayout title="Create your CircleUp account" subtitle="Start messaging and collaborating with your circles.">
      {confirmationSent ? (
        <div className="space-y-4 rounded-2xl border border-[var(--cu-accent)]/30 bg-[var(--cu-accent-soft)] p-5">
          <div className="flex items-center gap-2.5 text-[var(--cu-accent)]">
            <CheckCircle2 className="h-5 w-5" />
            <h3 className="text-base font-semibold text-[var(--cu-text)]">Verify your email address</h3>
          </div>
          <p className="text-sm text-[var(--cu-text-muted)]">
            Your CircleUp account was created. Confirm your email via the link sent by Auth Service, then sign in.
          </p>
          <Button onClick={() => navigate("/login")} className="w-full">
            Go to sign in
          </Button>
        </div>
      ) : (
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
            <label htmlFor="reg-email" className="mb-1.5 block text-sm font-medium text-[var(--cu-text)]">
              Email address
            </label>
            <input
              id="reg-email"
              type="email"
              autoComplete="email"
              placeholder="you@example.com"
              {...register("email")}
              className="w-full rounded-xl border border-[var(--cu-border)] bg-[var(--cu-surface-elevated)] px-3.5 py-2.5 text-sm text-[var(--cu-text)] outline-none transition focus:border-[var(--cu-accent)] focus:ring-2 focus:ring-[var(--cu-accent)]/20"
            />
            {errors.email && <p className="mt-1 text-xs text-[var(--cu-danger)]">{errors.email.message}</p>}
          </div>

          <div>
            <label htmlFor="reg-password" className="mb-1.5 block text-sm font-medium text-[var(--cu-text)]">
              Password
            </label>
            <div className="relative">
              <input
                id="reg-password"
                type={showPassword ? "text" : "password"}
                autoComplete="new-password"
                placeholder="At least 8 characters"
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

          <div>
            <label htmlFor="reg-confirm" className="mb-1.5 block text-sm font-medium text-[var(--cu-text)]">
              Confirm password
            </label>
            <input
              id="reg-confirm"
              type={showPassword ? "text" : "password"}
              autoComplete="new-password"
              placeholder="Re-enter your password"
              {...register("confirmPassword")}
              className="w-full rounded-xl border border-[var(--cu-border)] bg-[var(--cu-surface-elevated)] px-3.5 py-2.5 text-sm text-[var(--cu-text)] outline-none transition focus:border-[var(--cu-accent)] focus:ring-2 focus:ring-[var(--cu-accent)]/20"
            />
            {errors.confirmPassword && (
              <p className="mt-1 text-xs text-[var(--cu-danger)]">{errors.confirmPassword.message}</p>
            )}
          </div>

          <Button type="submit" disabled={isSubmitting} className="w-full py-2.5">
            {isSubmitting ? <Loader2 className="h-4 w-4 animate-spin" /> : <UserPlus className="h-4 w-4" />}
            {isSubmitting ? "Creating account..." : "Create account"}
          </Button>

          <div className="flex items-center gap-3 py-1">
            <span className="h-px flex-1 bg-[var(--cu-border)]" />
            <span className="text-xs font-medium text-[var(--cu-text-subtle)]">or continue with</span>
            <span className="h-px flex-1 bg-[var(--cu-border)]" />
          </div>

          <ContinueWithGoogleButton nextPath="/app" onError={setServerError} />

          <p className="pt-2 text-center text-sm text-[var(--cu-text-muted)]">
            Already have an account?{" "}
            <Link to="/login" className="font-semibold text-[var(--cu-accent)] hover:underline">
              Sign in
            </Link>
          </p>
        </form>
      )}
    </AuthLayout>
  );
}
