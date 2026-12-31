import { useEffect, useState } from "react";
import { useForm, useWatch } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { useQueryClient } from "@tanstack/react-query";
import { KeyRound, Loader2, Save, ShieldCheck, UserCheck } from "lucide-react";
import { Avatar } from "../../../components/Avatar";
import { Button } from "../../../components/Button";
import { changePasswordSchema, profileSchema } from "../../../lib/validators";
import { authService } from "../../../services/authService";
import { getAccountAuthInfo } from "../../../services/supabaseOAuth";
import { useAuthStore } from "../../../store/authStore";
import { useUiStore } from "../../../store/uiStore";
import { extractApiError } from "../../../lib/utils";

export function ProfileView({ profile, authUser = null }) {
  const queryClient = useQueryClient();
  const storeUser = useAuthStore((s) => s.user);
  const setProfile = useAuthStore((s) => s.setProfile);
  const pushToast = useUiStore((s) => s.pushToast);
  const [pwError, setPwError] = useState("");
  const authInfo = getAccountAuthInfo(profile, authUser || storeUser);

  const profileForm = useForm({
    resolver: zodResolver(profileSchema),
    defaultValues: {
      full_name: profile?.full_name || "",
      username: profile?.username || "",
      bio: profile?.bio || "",
      avatar_url: profile?.avatar_url || "",
    },
  });

  useEffect(() => {
    if (profile) {
      profileForm.reset({
        full_name: profile.full_name || "",
        username: profile.username || "",
        bio: profile.bio || "",
        avatar_url: profile.avatar_url || "",
      });
    }
  }, [profile, profileForm]);

  const pwForm = useForm({
    resolver: zodResolver(changePasswordSchema),
    defaultValues: { current_password: "", new_password: "" },
  });

  const onSaveProfile = async (values) => {
    try {
      const updated = await authService.updateProfile({
        full_name: values.full_name || null,
        username: values.username || null,
        bio: values.bio || null,
        avatar_url: values.avatar_url || null,
      });
      setProfile(updated);
      await queryClient.invalidateQueries({ queryKey: ["auth", "me"] });
      pushToast({ title: "Profile updated", tone: "success" });
    } catch (err) {
      pushToast({ title: "Update failed", description: extractApiError(err), tone: "error" });
    }
  };

  const onChangePassword = async (values) => {
    setPwError("");
    try {
      await authService.changePassword(values);
      pwForm.reset();
      pushToast({
        title: "Password updated",
        description: "Other active sessions were revoked.",
        tone: "success",
      });
    } catch (err) {
      setPwError(extractApiError(err, "Unable to change password"));
    }
  };

  const watchedAvatar = useWatch({ control: profileForm.control, name: "avatar_url" });
  const displayName = profile?.full_name || profile?.username || profile?.email || "CircleUp Member";

  return (
    <div className="cu-scroll flex-1 overflow-y-auto p-6">
      <div className="mx-auto max-w-2xl space-y-6">
        <div className="flex items-center gap-4 rounded-2xl border border-[var(--cu-border)] bg-[var(--cu-surface)] p-5 shadow-xs">
          <Avatar src={watchedAvatar || profile?.avatar_url} name={displayName} size="xl" />
          <div className="min-w-0">
            <h2 className="truncate text-lg font-bold text-[var(--cu-text)]">{displayName}</h2>
            <p className="truncate text-sm text-[var(--cu-text-muted)]">{profile?.email}</p>
            <div className="mt-1.5 flex flex-wrap items-center gap-1.5">
              <span className="inline-flex items-center gap-1 rounded-full bg-[var(--cu-accent-soft)] px-2.5 py-0.5 text-[11px] font-semibold uppercase text-[var(--cu-accent)]">
                <UserCheck className="h-3 w-3" />
                {profile?.role || "user"}
              </span>
              {authInfo.hasGoogleLinked && (
                <span className="inline-flex items-center gap-1 rounded-full border border-[var(--cu-border)] bg-[var(--cu-surface-elevated)] px-2.5 py-0.5 text-[11px] font-medium text-[var(--cu-text-muted)]">
                  <ShieldCheck className="h-3 w-3 text-[var(--cu-accent)]" />
                  Google Linked
                </span>
              )}
            </div>
          </div>
        </div>

        <form
          onSubmit={profileForm.handleSubmit(onSaveProfile)}
          className="space-y-4 rounded-2xl border border-[var(--cu-border)] bg-[var(--cu-surface)] p-5 shadow-xs"
        >
          <h3 className="text-sm font-bold text-[var(--cu-text)]">Edit Profile</h3>

          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            <div>
              <label htmlFor="prof-fullname" className="mb-1 block text-xs font-semibold text-[var(--cu-text)]">
                Full name
              </label>
              <input
                id="prof-fullname"
                type="text"
                {...profileForm.register("full_name")}
                className="w-full rounded-xl border border-[var(--cu-border)] bg-[var(--cu-surface-elevated)] px-3.5 py-2 text-sm text-[var(--cu-text)] outline-none focus:border-[var(--cu-accent)]"
              />
              {profileForm.formState.errors.full_name && (
                <p className="mt-1 text-xs text-[var(--cu-danger)]">
                  {profileForm.formState.errors.full_name.message}
                </p>
              )}
            </div>

            <div>
              <label htmlFor="prof-username" className="mb-1 block text-xs font-semibold text-[var(--cu-text)]">
                Username
              </label>
              <input
                id="prof-username"
                type="text"
                {...profileForm.register("username")}
                className="w-full rounded-xl border border-[var(--cu-border)] bg-[var(--cu-surface-elevated)] px-3.5 py-2 text-sm text-[var(--cu-text)] outline-none focus:border-[var(--cu-accent)]"
              />
              {profileForm.formState.errors.username && (
                <p className="mt-1 text-xs text-[var(--cu-danger)]">
                  {profileForm.formState.errors.username.message}
                </p>
              )}
            </div>
          </div>

          <div>
            <label htmlFor="prof-avatar" className="mb-1 block text-xs font-semibold text-[var(--cu-text)]">
              Profile photo URL (HTTPS/HTTP)
            </label>
            <input
              id="prof-avatar"
              type="url"
              placeholder="https://example.com/avatar.jpg"
              {...profileForm.register("avatar_url")}
              className="w-full rounded-xl border border-[var(--cu-border)] bg-[var(--cu-surface-elevated)] px-3.5 py-2 text-sm text-[var(--cu-text)] outline-none focus:border-[var(--cu-accent)]"
            />
            {profileForm.formState.errors.avatar_url && (
              <p className="mt-1 text-xs text-[var(--cu-danger)]">
                {profileForm.formState.errors.avatar_url.message}
              </p>
            )}
          </div>

          <div>
            <label htmlFor="prof-bio" className="mb-1 block text-xs font-semibold text-[var(--cu-text)]">
              About / Bio
            </label>
            <textarea
              id="prof-bio"
              rows={3}
              {...profileForm.register("bio")}
              className="w-full resize-none rounded-xl border border-[var(--cu-border)] bg-[var(--cu-surface-elevated)] px-3.5 py-2 text-sm text-[var(--cu-text)] outline-none focus:border-[var(--cu-accent)]"
            />
            {profileForm.formState.errors.bio && (
              <p className="mt-1 text-xs text-[var(--cu-danger)]">
                {profileForm.formState.errors.bio.message}
              </p>
            )}
          </div>

          <div className="flex justify-end">
            <Button type="submit" disabled={profileForm.formState.isSubmitting}>
              {profileForm.formState.isSubmitting ? (
                <Loader2 className="h-4 w-4 animate-spin" />
              ) : (
                <Save className="h-4 w-4" />
              )}
              Save Profile
            </Button>
          </div>
        </form>

        {authInfo.isGoogleOnly ? (
          <section className="space-y-3 rounded-2xl border border-[var(--cu-border)] bg-[var(--cu-surface)] p-5 shadow-xs">
            <h3 className="flex items-center gap-2 text-sm font-bold text-[var(--cu-text)]">
              <KeyRound className="h-4 w-4 text-[var(--cu-accent)]" />
              Password &amp; Sign-In
            </h3>
            <p className="text-sm text-[var(--cu-text-muted)]">
              This account signs in exclusively with Google, so no CircleUp password is stored here.
              Password changes, recovery, and two-step verification are managed securely in your Google Account.
            </p>
            <div className="flex justify-end">
              <a
                href="https://myaccount.google.com/security"
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex items-center justify-center rounded-xl border border-[var(--cu-border)] bg-[var(--cu-surface-elevated)] px-3.5 py-2 text-xs font-semibold text-[var(--cu-text)] transition hover:bg-[var(--cu-surface-hover)]"
              >
                Manage Google Account Security
              </a>
            </div>
          </section>
        ) : (
          <form
            onSubmit={pwForm.handleSubmit(onChangePassword)}
            className="space-y-4 rounded-2xl border border-[var(--cu-border)] bg-[var(--cu-surface)] p-5 shadow-xs"
          >
            <h3 className="flex items-center gap-2 text-sm font-bold text-[var(--cu-text)]">
              <KeyRound className="h-4 w-4 text-[var(--cu-accent)]" />
              Change Password
            </h3>

            {authInfo.hasGoogleLinked && (
              <p className="text-xs text-[var(--cu-text-muted)]">
                Changing your CircleUp password updates email/password sign-in only and does not affect your Google Account password.
              </p>
            )}

            {pwError && (
              <div className="rounded-xl border border-[var(--cu-danger)]/30 bg-[var(--cu-danger)]/10 px-3 py-2 text-xs text-[var(--cu-danger)]">
                {pwError}
              </div>
            )}

            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
              <div>
                <label htmlFor="pw-curr" className="mb-1 block text-xs font-semibold text-[var(--cu-text)]">
                  Current password
                </label>
                <input
                  id="pw-curr"
                  type="password"
                  {...pwForm.register("current_password")}
                  className="w-full rounded-xl border border-[var(--cu-border)] bg-[var(--cu-surface-elevated)] px-3.5 py-2 text-sm text-[var(--cu-text)] outline-none focus:border-[var(--cu-accent)]"
                />
                {pwForm.formState.errors.current_password && (
                  <p className="mt-1 text-xs text-[var(--cu-danger)]">
                    {pwForm.formState.errors.current_password.message}
                  </p>
                )}
              </div>

              <div>
                <label htmlFor="pw-new" className="mb-1 block text-xs font-semibold text-[var(--cu-text)]">
                  New password
                </label>
                <input
                  id="pw-new"
                  type="password"
                  {...pwForm.register("new_password")}
                  className="w-full rounded-xl border border-[var(--cu-border)] bg-[var(--cu-surface-elevated)] px-3.5 py-2 text-sm text-[var(--cu-text)] outline-none focus:border-[var(--cu-accent)]"
                />
                {pwForm.formState.errors.new_password && (
                  <p className="mt-1 text-xs text-[var(--cu-danger)]">
                    {pwForm.formState.errors.new_password.message}
                  </p>
                )}
              </div>
            </div>

            <div className="flex justify-end">
              <Button type="submit" variant="secondary" disabled={pwForm.formState.isSubmitting}>
                Update Password
              </Button>
            </div>
          </form>
        )}
      </div>
    </div>
  );
}
