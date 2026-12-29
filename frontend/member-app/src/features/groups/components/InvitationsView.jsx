import { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Check, X, MailCheck, Link2 } from "lucide-react";
import { Button } from "../../../components/Button";
import { EmptyState } from "../../../components/EmptyState";
import { Skeleton } from "../../../components/Skeleton";
import { groupService } from "../../../services/groupService";
import { useUiStore } from "../../../store/uiStore";
import { extractApiError } from "../../../lib/utils";

export function InvitationsView({ onOpenJoinLink, onAcceptedGroup }) {
  const queryClient = useQueryClient();
  const pushToast = useUiStore((s) => s.pushToast);
  const [busyId, setBusyId] = useState("");

  const invitationsQuery = useQuery({
    queryKey: ["invitations", "mine"],
    queryFn: () => groupService.getMyInvitations(),
  });

  const handleDecision = async (invitationId, action) => {
    setBusyId(invitationId);
    try {
      const res =
        action === "accept"
          ? await groupService.acceptInvitation(invitationId)
          : await groupService.declineInvitation(invitationId);
      await queryClient.invalidateQueries({ queryKey: ["invitations"] });
      await queryClient.invalidateQueries({ queryKey: ["groups"] });
      pushToast({
        title: action === "accept" ? "Invitation accepted" : "Invitation declined",
        tone: action === "accept" ? "success" : "info",
      });
      if (action === "accept" && res?.group_id) {
        onAcceptedGroup?.(res.group_id);
      }
    } catch (err) {
      pushToast({ title: "Action failed", description: extractApiError(err), tone: "error" });
    } finally {
      setBusyId("");
    }
  };

  return (
    <div className="cu-scroll flex-1 overflow-y-auto p-6">
      <div className="mx-auto max-w-2xl space-y-6">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="text-xl font-bold text-[var(--cu-text)]">Group Invitations</h2>
            <p className="text-sm text-[var(--cu-text-muted)]">
              Accept invitations sent to your verified email or phone, or join directly via token.
            </p>
          </div>
          <Button size="sm" onClick={onOpenJoinLink}>
            <Link2 className="h-4 w-4" />
            Join with invite link
          </Button>
        </div>

        {invitationsQuery.isLoading ? (
          <div className="space-y-3">
            <Skeleton className="h-20 w-full" />
            <Skeleton className="h-20 w-full" />
          </div>
        ) : invitationsQuery.isError ? (
          <div className="rounded-xl border border-[var(--cu-danger)]/30 bg-[var(--cu-danger)]/10 p-4 text-sm text-[var(--cu-danger)]">
            {extractApiError(invitationsQuery.error, "Unable to load invitations")}
          </div>
        ) : (invitationsQuery.data || []).length === 0 ? (
          <EmptyState
            icon={<MailCheck className="h-6 w-6" />}
            title="No pending invitations"
            description="When someone invites your verified email or phone to a CircleUp group, it appears here."
            action={
              <Button variant="secondary" size="sm" onClick={onOpenJoinLink}>
                Have an invite link?
              </Button>
            }
          />
        ) : (
          <div className="space-y-3">
            {invitationsQuery.data.map((inv) => (
              <div
                key={inv.id}
                className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-[var(--cu-border)] bg-[var(--cu-surface)] p-4 shadow-xs"
              >
                <div>
                  <h3 className="text-sm font-bold text-[var(--cu-text)]">
                    {inv.group_name || `Group ${inv.group_id?.slice(0, 8)}`}
                  </h3>
                  <p className="mt-0.5 text-xs text-[var(--cu-text-muted)]">
                    Via {inv.invite_type} • Status: {inv.status}
                  </p>
                </div>

                <div className="flex items-center gap-2">
                  <Button
                    size="xs"
                    variant="secondary"
                    disabled={busyId === inv.id}
                    onClick={() => handleDecision(inv.id, "decline")}
                  >
                    <X className="h-3.5 w-3.5" />
                    Decline
                  </Button>
                  <Button
                    size="xs"
                    disabled={busyId === inv.id}
                    onClick={() => handleDecision(inv.id, "accept")}
                  >
                    <Check className="h-3.5 w-3.5" />
                    Accept
                  </Button>
                </div>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
