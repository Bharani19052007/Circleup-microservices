import { cn } from "../lib/utils";

export function EmptyState({ icon, title, description, action = null, className = "" }) {
  return (
    <div className={cn("flex flex-col items-center justify-center px-6 py-12 text-center", className)}>
      {icon && (
        <div className="mb-4 flex h-14 w-14 items-center justify-center rounded-2xl bg-[var(--cu-accent-soft)] text-[var(--cu-accent)]">
          {icon}
        </div>
      )}
      <h3 className="text-base font-semibold text-[var(--cu-text)]">{title}</h3>
      {description && (
        <p className="mt-1.5 max-w-sm text-sm leading-relaxed text-[var(--cu-text-muted)]">{description}</p>
      )}
      {action && <div className="mt-5">{action}</div>}
    </div>
  );
}
