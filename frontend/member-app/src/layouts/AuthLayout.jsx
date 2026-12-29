import { ShieldCheck, Users, MapPin, Image as ImageIcon, Moon, Sun } from "lucide-react";
import { CircleUpLogo } from "../components/CircleUpLogo";
import { useTheme } from "../hooks/useTheme";

export function AuthLayout({ children, title, subtitle }) {
  const { theme, toggleTheme } = useTheme();

  return (
    <div className="min-h-screen w-full bg-[var(--cu-backdrop)] text-[var(--cu-text)] flex flex-col">
      <div className="relative h-28 w-full bg-gradient-to-r from-[#00875a] via-[#009e68] to-[#0d6e52]">
        <div className="mx-auto flex h-full max-w-6xl items-center justify-between px-4 sm:px-8">
          <div className="flex items-center gap-3 text-white">
            <CircleUpLogo size={38} />
            <div>
              <span className="text-lg font-bold tracking-tight">CircleUp</span>
              <p className="text-xs text-emerald-100">Connected Group Messaging &amp; Collaboration</p>
            </div>
          </div>
          <button
            type="button"
            onClick={toggleTheme}
            aria-label="Toggle theme"
            className="inline-flex items-center gap-1.5 rounded-xl bg-white/15 px-3 py-2 text-xs font-medium text-white backdrop-blur-sm transition hover:bg-white/25"
          >
            {theme === "dark" ? <Sun className="h-4 w-4" /> : <Moon className="h-4 w-4" />}
            <span className="hidden sm:inline">{theme === "dark" ? "Light mode" : "Dark mode"}</span>
          </button>
        </div>
      </div>

      <main className="mx-auto -mt-10 mb-10 grid w-full max-w-5xl flex-1 grid-cols-1 gap-6 px-4 sm:px-8 lg:grid-cols-12">
        <section className="order-2 flex flex-col justify-between rounded-2xl border border-[var(--cu-border)] bg-[var(--cu-surface)] p-6 shadow-[var(--cu-shadow)] lg:order-1 lg:col-span-5">
          <div>
            <span className="inline-flex items-center gap-1.5 rounded-full bg-[var(--cu-accent-soft)] px-3 py-1 text-xs font-semibold text-[var(--cu-accent)]">
              <ShieldCheck className="h-3.5 w-3.5" />
              Microservices Secured
            </span>
            <h1 className="mt-4 text-2xl font-bold tracking-tight text-[var(--cu-text)]">
              Stay coordinated with your circles in one workspace
            </h1>
            <p className="mt-2 text-sm leading-relaxed text-[var(--cu-text-muted)]">
              Manage private groups, share high-resolution photos, drop meetup pins, and track live team check-ins backed by CircleUp microservices.
            </p>

            <div className="mt-6 space-y-4">
              <div className="flex items-start gap-3">
                <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-[var(--cu-accent-soft)] text-[var(--cu-accent)]">
                  <Users className="h-4 w-4" />
                </div>
                <div>
                  <p className="text-sm font-semibold text-[var(--cu-text)]">Role-based Circles &amp; Invites</p>
                  <p className="text-xs text-[var(--cu-text-muted)]">
                    Create groups, invite via secure links, email or phone, and manage ownership.
                  </p>
                </div>
              </div>

              <div className="flex items-start gap-3">
                <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-[var(--cu-accent-soft)] text-[var(--cu-accent)]">
                  <ImageIcon className="h-4 w-4" />
                </div>
                <div>
                  <p className="text-sm font-semibold text-[var(--cu-text)]">Private Group Media Vault</p>
                  <p className="text-xs text-[var(--cu-text-muted)]">
                    Upload images with live progress, preview galleries, and download via signed URLs.
                  </p>
                </div>
              </div>

              <div className="flex items-start gap-3">
                <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-[var(--cu-accent-soft)] text-[var(--cu-accent)]">
                  <MapPin className="h-4 w-4" />
                </div>
                <div>
                  <p className="text-sm font-semibold text-[var(--cu-text)]">Scoped Live Location &amp; Pins</p>
                  <p className="text-xs text-[var(--cu-text-muted)]">
                    Share time-bounded coordinates strictly with verified group members.
                  </p>
                </div>
              </div>
            </div>
          </div>

          <p className="mt-6 border-t border-[var(--cu-border)] pt-4 text-xs text-[var(--cu-text-subtle)]">
            CircleUp Member Portal • Auth on :5001 • Groups on :3002 • Location on :5000 • Media on :5004
          </p>
        </section>

        <section className="order-1 flex flex-col justify-center rounded-2xl border border-[var(--cu-border)] bg-[var(--cu-surface)] p-6 shadow-[var(--cu-shadow)] sm:p-8 lg:order-2 lg:col-span-7">
          {title && (
            <div className="mb-6">
              <h2 className="text-xl font-bold tracking-tight text-[var(--cu-text)]">{title}</h2>
              {subtitle && <p className="mt-1 text-sm text-[var(--cu-text-muted)]">{subtitle}</p>}
            </div>
          )}
          {children}
        </section>
      </main>
    </div>
  );
}
