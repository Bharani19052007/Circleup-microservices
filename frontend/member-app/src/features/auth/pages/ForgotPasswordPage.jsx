import { useState } from "react";
import { Link } from "react-router-dom";
import { useForm } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { ArrowLeft, Loader2, Mail } from "lucide-react";
import { AuthLayout } from "../../../layouts/AuthLayout";
import { Button } from "../../../components/Button";
import { forgotPasswordSchema } from "../../../lib/validators";
import { authService } from "../../../services/authService";
import { extractApiError } from "../../../lib/utils";

export function ForgotPasswordPage() {
  const [sentMessage, setSentMessage] = useState("");
  const [serverError, setServerError] = useState("");

  const {
    register,
    handleSubmit,
    formState: { errors, isSubmitting },
  } = useForm({
    resolver: zodResolver(forgotPasswordSchema),
    defaultValues: { email: "" },
  });

  const onSubmit = async (values) => {
    setServerError("");
    setSentMessage("");
    try {
      const res = await authService.forgotPassword(values);
      setSentMessage(
        res?.message || "If an account exists for this email, a password reset link will be sent."
      );
    } catch (err) {
      setServerError(extractApiError(err, "Unable to send reset email right now."));
    }
  };

  return (
    <AuthLayout
      title="Reset your password"
      subtitle="Enter your registered email and we will send recovery instructions."
    >
      <form onSubmit={handleSubmit(onSubmit)} className="space-y-4" noValidate>
        {serverError && (
          <div className="rounded-xl border border-[var(--cu-danger)]/30 bg-[var(--cu-danger)]/10 px-3.5 py-2.5 text-sm text-[var(--cu-danger)]">
            {serverError}
          </div>
        )}
        {sentMessage && (
          <div className="rounded-xl border border-[var(--cu-accent)]/30 bg-[var(--cu-accent-soft)] px-3.5 py-3 text-sm text-[var(--cu-text)]">
            {sentMessage}
          </div>
        )}

        <div>
          <label htmlFor="forgot-email" className="mb-1.5 block text-sm font-medium text-[var(--cu-text)]">
            Email address
          </label>
          <input
            id="forgot-email"
            type="email"
            placeholder="you@example.com"
            {...register("email")}
            className="w-full rounded-xl border border-[var(--cu-border)] bg-[var(--cu-surface-elevated)] px-3.5 py-2.5 text-sm text-[var(--cu-text)] outline-none transition focus:border-[var(--cu-accent)] focus:ring-2 focus:ring-[var(--cu-accent)]/20"
          />
          {errors.email && <p className="mt-1 text-xs text-[var(--cu-danger)]">{errors.email.message}</p>}
        </div>

        <Button type="submit" disabled={isSubmitting} className="w-full py-2.5">
          {isSubmitting ? <Loader2 className="h-4 w-4 animate-spin" /> : <Mail className="h-4 w-4" />}
          {isSubmitting ? "Sending recovery email..." : "Send reset link"}
        </Button>

        <div className="pt-2 text-center">
          <Link
            to="/login"
            className="inline-flex items-center gap-1.5 text-sm font-medium text-[var(--cu-accent)] hover:underline"
          >
            <ArrowLeft className="h-4 w-4" />
            Back to sign in
          </Link>
        </div>
      </form>
    </AuthLayout>
  );
}
