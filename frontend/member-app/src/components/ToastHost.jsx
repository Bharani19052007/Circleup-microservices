import { AnimatePresence, motion } from "framer-motion";
import { AlertCircle, CheckCircle2, Info, X } from "lucide-react";
import { useUiStore } from "../store/uiStore";

export function ToastHost() {
  const toasts = useUiStore((s) => s.toasts);
  const dismissToast = useUiStore((s) => s.dismissToast);

  return (
    <div className="pointer-events-none fixed bottom-4 right-4 z-[60] flex max-w-sm flex-col gap-2">
      <AnimatePresence>
        {toasts.map((toast) => {
          const icon =
            toast.tone === "error" ? (
              <AlertCircle className="h-4 w-4 text-[var(--cu-danger)]" />
            ) : toast.tone === "success" ? (
              <CheckCircle2 className="h-4 w-4 text-[var(--cu-accent)]" />
            ) : (
              <Info className="h-4 w-4 text-[var(--cu-accent)]" />
            );

          return (
            <motion.div
              key={toast.id}
              initial={{ opacity: 0, y: 12, scale: 0.96 }}
              animate={{ opacity: 1, y: 0, scale: 1 }}
              exit={{ opacity: 0, y: 8, scale: 0.96 }}
              className="pointer-events-auto flex items-start gap-2.5 rounded-xl border border-[var(--cu-border)] bg-[var(--cu-surface)] px-3.5 py-3 shadow-lg"
            >
              <div className="mt-0.5 shrink-0">{icon}</div>
              <div className="min-w-0 flex-1">
                <p className="text-xs font-semibold text-[var(--cu-text)]">{toast.title}</p>
                {toast.description && (
                  <p className="mt-0.5 text-xs text-[var(--cu-text-muted)]">{toast.description}</p>
                )}
              </div>
              <button
                type="button"
                onClick={() => dismissToast(toast.id)}
                className="rounded p-0.5 text-[var(--cu-text-subtle)] hover:text-[var(--cu-text)]"
                aria-label="Dismiss notification"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            </motion.div>
          );
        })}
      </AnimatePresence>
    </div>
  );
}
