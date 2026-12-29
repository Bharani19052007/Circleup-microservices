import { cn } from "../lib/utils";

export function Button({
  children,
  variant = "primary",
  size = "md",
  className = "",
  type = "button",
  disabled = false,
  ...props
}) {
  const base =
    "inline-flex items-center justify-center gap-2 rounded-xl font-medium transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--cu-accent)] disabled:cursor-not-allowed disabled:opacity-55 cursor-pointer";

  const variants = {
    primary:
      "bg-[var(--cu-accent)] text-white hover:bg-[var(--cu-accent-strong)] shadow-sm",
    secondary:
      "bg-[var(--cu-surface-elevated)] text-[var(--cu-text)] border border-[var(--cu-border)] hover:bg-[var(--cu-surface-hover)]",
    ghost:
      "text-[var(--cu-text-muted)] hover:bg-[var(--cu-surface-hover)] hover:text-[var(--cu-text)]",
    danger:
      "bg-[var(--cu-danger)]/10 text-[var(--cu-danger)] hover:bg-[var(--cu-danger)]/20 border border-[var(--cu-danger)]/25",
  };

  const sizes = {
    xs: "px-2.5 py-1.5 text-xs",
    sm: "px-3 py-1.5 text-sm",
    md: "px-4 py-2.5 text-sm",
    lg: "px-5 py-3 text-base",
  };

  return (
    <button
      type={type}
      disabled={disabled}
      className={cn(base, variants[variant], sizes[size], className)}
      {...props}
    >
      {children}
    </button>
  );
}
