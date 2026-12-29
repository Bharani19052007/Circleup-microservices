import { useState } from "react";
import { MessageSquarePlus } from "lucide-react";
import { Modal } from "../../../components/Modal";
import { Button } from "../../../components/Button";

const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function NewPreviewChatModal({ open, onClose, onCreate, contacts = [] }) {
  const [recipientUserId, setRecipientUserId] = useState("");
  const [error, setError] = useState("");
  const [submitting, setSubmitting] = useState(false);

  const handleSubmit = async (e) => {
    e.preventDefault();
    const trimmed = recipientUserId.trim().toLowerCase();
    if (!UUID_REGEX.test(trimmed)) {
      setError("Enter a valid recipient User UUID.");
      return;
    }

    setError("");
    setSubmitting(true);
    try {
      await onCreate(trimmed);
      setRecipientUserId("");
      onClose();
    } catch (err) {
      setError(err?.response?.data?.message || err?.message || "Unable to open direct chat.");
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <Modal
      open={open}
      onClose={onClose}
      title="New Direct Chat"
      subtitle="Start or open a real-time 1-to-1 conversation with another CircleUp user."
    >
      <form onSubmit={handleSubmit} className="space-y-4">
        {contacts.length > 0 && (
          <div>
            <p className="mb-1.5 text-xs font-semibold text-[var(--cu-text)]">
              Fellow Group Members
            </p>
            <div className="cu-scroll flex max-h-32 flex-wrap gap-1.5 overflow-y-auto">
              {contacts.map((member) => {
                const uid = member.user_id || member.id;
                const label = member.full_name || member.username || member.email || String(uid).slice(0, 8);
                return (
                  <button
                    key={uid}
                    type="button"
                    onClick={() => {
                      setRecipientUserId(uid);
                      setError("");
                    }}
                    className="rounded-lg border border-[var(--cu-border)] bg-[var(--cu-surface-elevated)] px-2.5 py-1 text-xs text-[var(--cu-text)] transition hover:border-[var(--cu-accent)] cursor-pointer"
                  >
                    {label}
                  </button>
                );
              })}
            </div>
          </div>
        )}

        <div>
          <label htmlFor="dm-recipient-id" className="mb-1 block text-xs font-semibold text-[var(--cu-text)]">
            Recipient User ID (UUID)
          </label>
          <input
            id="dm-recipient-id"
            type="text"
            value={recipientUserId}
            onChange={(e) => {
              setRecipientUserId(e.target.value);
              if (error) setError("");
            }}
            placeholder="e.g. 11111111-1111-4111-8111-111111111111"
            required
            className="w-full rounded-xl border border-[var(--cu-border)] bg-[var(--cu-surface-elevated)] px-3.5 py-2.5 text-sm text-[var(--cu-text)] outline-none focus:border-[var(--cu-accent)]"
          />
          {error && <p className="mt-1.5 text-xs text-red-500">{error}</p>}
        </div>

        <div className="flex justify-end gap-2">
          <Button variant="secondary" onClick={onClose} disabled={submitting}>
            Cancel
          </Button>
          <Button type="submit" disabled={submitting}>
            <MessageSquarePlus className="h-4 w-4" />
            {submitting ? "Opening..." : "Start Chat"}
          </Button>
        </div>
      </form>
    </Modal>
  );
}
