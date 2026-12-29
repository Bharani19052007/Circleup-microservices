import { useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { Link2, Loader2 } from "lucide-react";
import { Modal } from "../../../components/Modal";
import { Button } from "../../../components/Button";
import { groupService } from "../../../services/groupService";
import { useUiStore } from "../../../store/uiStore";
import { extractApiError } from "../../../lib/utils";

function extractToken(raw) {
  const trimmed = raw.trim();
  if (!trimmed) return "";
  try {
    if (trimmed.includes("://") || trimmed.includes("token=")) {
      const url = new URL(trimmed.startsWith("http") ? trimmed : `https://circleup.local/${trimmed.replace(/^\/+/, "")}`);
      return url.searchParams.get("token")?.trim() || trimmed;
    }
  } catch {
    // Fallback to trimmed raw value
  }
  return trimmed;
}

export function JoinByLinkModal({ open, onClose, onJoined }) {
  const queryClient = useQueryClient();
  const pushToast = useUiStore((s) => s.pushToast);
  const [rawInput, setRawInput] = useState("");
  const [error, setError] = useState("");
  const [submitting, setSubmitting] = useState(false);

  const handleJoin = async (e) => {
    e.preventDefault();
    setError("");
    const token = extractToken(rawInput);
    if (!token) {
      setError("Paste a valid CircleUp invitation link or token.");
      return;
    }

    setSubmitting(true);
    try {
      const result = await groupService.joinByLink(token);
      await queryClient.invalidateQueries({ queryKey: ["groups"] });
      await queryClient.invalidateQueries({ queryKey: ["invitations"] });
      pushToast({ title: "Joined group", description: "You are now a member of the group.", tone: "success" });
      setRawInput("");
      onJoined?.(result);
      onClose();
    } catch (err) {
      setError(extractApiError(err, "Unable to join group with this invitation token."));
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <Modal open={open} onClose={onClose} title="Join Group via Invite Link" subtitle="Paste an invitation URL or 64-character token.">
      <form onSubmit={handleJoin} className="space-y-4">
        {error && (
          <div className="rounded-xl border border-[var(--cu-danger)]/30 bg-[var(--cu-danger)]/10 px-3 py-2 text-xs text-[var(--cu-danger)]">
            {error}
          </div>
        )}

        <div>
          <label htmlFor="join-link-input" className="mb-1 block text-xs font-semibold text-[var(--cu-text)]">
            Invitation URL or token
          </label>
          <input
            id="join-link-input"
            type="text"
            value={rawInput}
            onChange={(e) => setRawInput(e.target.value)}
            placeholder="http://localhost:5173/join?token=..."
            className="w-full rounded-xl border border-[var(--cu-border)] bg-[var(--cu-surface-elevated)] px-3.5 py-2.5 text-sm text-[var(--cu-text)] outline-none focus:border-[var(--cu-accent)]"
          />
        </div>

        <div className="flex justify-end gap-2">
          <Button variant="secondary" onClick={onClose}>
            Cancel
          </Button>
          <Button type="submit" disabled={submitting}>
            {submitting ? <Loader2 className="h-4 w-4 animate-spin" /> : <Link2 className="h-4 w-4" />}
            Join Group
          </Button>
        </div>
      </form>
    </Modal>
  );
}
