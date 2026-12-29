import { useMemo, useState } from "react";
import { Link, useNavigate, useSearchParams } from "react-router-dom";
import { useForm } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { KeyRound, Loader2 } from "lucide-react";
import { AuthLayout } from "../../../layouts/AuthLayout";
import { Button } from "../../../components/Button";
import { resetPasswordSchema } from "../../../lib/validators";
import { authService } from "../../../services/authService";
import { extractApiError } from "../../../lib/utils";

function extractRecoveryTokens(searchParams) {
  const hash = window.location.hash?.startsWith("#") ? window.location.hash.slice(1) : "";
  const hashParams = new URLSearchParams(hash);
  const accessToken = hashParams.get("access_token") || searchParams.get("access_token") || "";
  const refreshToken = hashParams.get("refresh_token") || searchParams.get("refresh_token") || "";
  return { accessToken, refreshToken };
}

export function ResetPasswordPage() {
  const [searchParams] = useSearchParams();
  const navigate = useNavigate();
  const tokens = useMemo(() => extractRecoveryTokens(searchParams), [searchParams]);
  const [serverError, setServerError] = useState("");
  const [done, setDone] = useState(false);

  const {
    register,
    handleSubmit,
    formState: { errors, isSubmitting },
  } = useForm({
    resolver: zodResolver(resetPasswordSchema),
    defaultValues: { new_password: "", confirmPassword: "" },
  });

  const onSubmit = async (values) => {
    setServerError("");
    if (!tokens.accessToken || !tokens.refreshToken) {
      setServerError("Recovery session tokens are missing or expired. Request a new password reset email.");
      return;
    }

    try {
      await authService.resetPassword({
        access_token: tokens.accessToken,
        refresh_token: tokens.refreshToken,
        new_password: values.new_password,
      });
      setDone(true);
    } catch (err) {
      setServerError(extractApiError(err, "Unable to reset password. Your recovery link may have expired."));
    }
  };

  return (
    <AuthLayout title="Set a new password" subtitle="Choose a strong password (8–128 characters) for your account.">
      {done ? (
        <div className="space-y-4 rounded-2xl border border-[var(--cu-accent)]/30 bg-[var(--cu-accent-soft)] p-5">
          <p className="text-sm font-medium text-[var(--cu-text)]">
            Your password has been updated and other active sessions were signed out.
          </p>
          <Button onClick={() => navigate("/login")} className="w-full">
            Sign in with new password
          </Button>
        </div>
      ) : (
        <form onSubmit={handleSubmit(onSubmit)} className="space-y-4" noValidate>
          {!tokens.accessToken && (
            <div className="rounded-xl border border-[var(--cu-warning)]/40 bg-[var(--cu-warning)]/10 px-3.5 py-2.5 text-xs text-[var(--cu-text)]">
              Open this page from your password-reset email link so recovery tokens are present in the URL.
            </div>
          )}

          {serverError && (
            <div className="rounded-xl border border-[var(--cu-danger)]/30 bg-[var(--cu-danger)]/10 px-3.5 py-2.5 text-sm text-[var(--cu-danger)]">
              {serverError}
            </div>
          )}

          <div>
            <label htmlFor="reset-new-pw" className="mb-1.5 block text-sm font-medium text-[var(--cu-text)]">
              New password
            </label>
            <input
              id="reset-new-pw"
              type="password"
              autoComplete="new-password"
              {...register("new_password")}
              className="w-full rounded-xl border border-[var(--cu-border)] bg-[var(--cu-surface-elevated)] px-3.5 py-2.5 text-sm text-[var(--cu-text)] outline-none focus:border-[var(--cu-accent)]"
            />
            {errors.new_password && (
              <p className="mt-1 text-xs text-[var(--cu-danger)]">{errors.new_password.message}</p>
            )}
          </div>

          <div>
            <label htmlFor="reset-confirm-pw" className="mb-1.5 block text-sm font-medium text-[var(--cu-text)]">
              Confirm new password
            </label>
            <input
              id="reset-confirm-pw"
              type="password"
              autoComplete="new-password"
              {...register("confirmPassword")}
              className="w-full rounded-xl border border-[var(--cu-border)] bg-[var(--cu-surface-elevated)] px-3.5 py-2.5 text-sm text-[var(--cu-text)] outline-none focus:border-[var(--cu-accent)]"
            />
            {errors.confirmPassword && (
              <p className="mt-1 text-xs text-[var(--cu-danger)]">{errors.confirmPassword.message}</p>
            )}
          </div>

          <Button type="submit" disabled={isSubmitting} className="w-full py-2.5">
            {isSubmitting ? <Loader2 className="h-4 w-4 animate-spin" /> : <KeyRound className="h-4 w-4" />}
            {isSubmitting ? "Updating password..." : "Reset password"}
          </Button>

          <p className="pt-2 text-center text-sm text-[var(--cu-text-muted)]">
            <Link to="/forgot-password" className="font-medium text-[var(--cu-accent)] hover:underline">
              Request a fresh reset link
            </Link>
          </p>
        </form>
      )}
    </AuthLayout>
  );
}
