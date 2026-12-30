import { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useForm, useWatch } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import {
  Crown,
  Shield,
  UserPlus,
  UserMinus,
  LogOut,
  Trash2,
  Copy,
  Check,
  Loader2,
  Ban,
  HardDrive,
  ReceiptIndianRupee,
} from "lucide-react";
import { Avatar } from "../../../components/Avatar";
import { Button } from "../../../components/Button";
import { Skeleton } from "../../../components/Skeleton";
import { groupService } from "../../../services/groupService";
import { invitationSchema } from "../../../lib/validators";
import { useUiStore } from "../../../store/uiStore";
import { extractApiError, formatBytes } from "../../../lib/utils";

export function GroupInfoDrawer({ group, currentUserId, onGroupRemoved, onOpenExpensesTab }) {
  const queryClient = useQueryClient();
  const pushToast = useUiStore((s) => s.pushToast);

  const [editing, setEditing] = useState(false);
  const [editName, setEditName] = useState(group.name || "");
  const [editDesc, setEditDesc] = useState(group.description || "");
  const [generatedLink, setGeneratedLink] = useState("");
  const [copied, setCopied] = useState(false);
  const [busyAction, setBusyAction] = useState("");

  const membersQuery = useQuery({
    queryKey: ["group", group.id, "members"],
    queryFn: () => groupService.getGroupMembers(group.id),
  });

  const myMembership = (membersQuery.data || []).find((m) => m.user_id === currentUserId);
  const isOwner = myMembership?.role === "OWNER" || group.role === "OWNER" || group.owner_id === currentUserId;

  const invitationsQuery = useQuery({
    queryKey: ["group", group.id, "invitations"],
    queryFn: () => groupService.getGroupInvitations(group.id),
    enabled: isOwner,
  });

  const storageQuery = useQuery({
    queryKey: ["group", group.id, "storage"],
    queryFn: () => groupService.getGroupStorage(group.id),
    retry: false,
  });

  const {
    register,
    control,
    handleSubmit,
    reset: resetInvite,
    formState: { errors: inviteErrors, isSubmitting: creatingInvite },
  } = useForm({
    resolver: zodResolver(invitationSchema),
    defaultValues: { invite_type: "LINK", recipient: "" },
  });

  const inviteType = useWatch({ control, name: "invite_type" });

  const handleSaveDetails = async (e) => {
    e.preventDefault();
    setBusyAction("save-details");
    try {
      await groupService.updateGroup(group.id, {
        name: editName.trim(),
        description: editDesc.trim() || null,
      });
      await queryClient.invalidateQueries({ queryKey: ["groups"] });
      setEditing(false);
      pushToast({ title: "Group updated", tone: "success" });
    } catch (err) {
      pushToast({ title: "Update failed", description: extractApiError(err), tone: "error" });
    } finally {
      setBusyAction("");
    }
  };

  const onCreateInvitation = async (values) => {
    try {
      const payload = { invite_type: values.invite_type };
      if (values.invite_type !== "LINK" && values.recipient) {
        payload.recipient = values.recipient.trim();
      }
      const created = await groupService.createInvitation(group.id, payload);
      if (created?.invitation_link) {
        setGeneratedLink(created.invitation_link);
      } else {
        setGeneratedLink("");
      }
      await queryClient.invalidateQueries({ queryKey: ["group", group.id, "invitations"] });
      pushToast({ title: "Invitation created", tone: "success" });
      resetInvite({ invite_type: values.invite_type, recipient: "" });
    } catch (err) {
      pushToast({ title: "Invitation error", description: extractApiError(err), tone: "error" });
    }
  };

  const handleCopyLink = async () => {
    if (!generatedLink) return;
    await navigator.clipboard.writeText(generatedLink);
    setCopied(true);
    setTimeout(() => setCopied(false), 1800);
  };

  const handleRemoveMember = async (memberUserId) => {
    setBusyAction(`rm-${memberUserId}`);
    try {
      await groupService.removeMember(group.id, memberUserId);
      await queryClient.invalidateQueries({ queryKey: ["group", group.id, "members"] });
      pushToast({ title: "Member removed", tone: "success" });
    } catch (err) {
      pushToast({ title: "Could not remove member", description: extractApiError(err), tone: "error" });
    } finally {
      setBusyAction("");
    }
  };

  const handleTransferOwnership = async (memberUserId) => {
    setBusyAction(`own-${memberUserId}`);
    try {
      await groupService.transferOwnership(group.id, memberUserId);
      await queryClient.invalidateQueries({ queryKey: ["groups"] });
      await queryClient.invalidateQueries({ queryKey: ["group", group.id, "members"] });
      pushToast({ title: "Ownership transferred", tone: "success" });
    } catch (err) {
      pushToast({ title: "Transfer failed", description: extractApiError(err), tone: "error" });
    } finally {
      setBusyAction("");
    }
  };

  const handleRevoke = async (invitationId) => {
    try {
      await groupService.revokeInvitation(invitationId);
      await queryClient.invalidateQueries({ queryKey: ["group", group.id, "invitations"] });
      pushToast({ title: "Invitation revoked", tone: "success" });
    } catch (err) {
      pushToast({ title: "Revoke failed", description: extractApiError(err), tone: "error" });
    }
  };

  const handleLeaveGroup = async () => {
    setBusyAction("leave");
    try {
      await groupService.leaveGroup(group.id);
      await queryClient.invalidateQueries({ queryKey: ["groups"] });
      pushToast({ title: `Left "${group.name}"`, tone: "info" });
      onGroupRemoved?.();
    } catch (err) {
      pushToast({ title: "Cannot leave group", description: extractApiError(err), tone: "error" });
    } finally {
      setBusyAction("");
    }
  };

  const handleDeleteGroup = async () => {
    if (!window.confirm(`Permanently delete group "${group.name}"?`)) return;
    setBusyAction("delete");
    try {
      await groupService.deleteGroup(group.id);
      await queryClient.invalidateQueries({ queryKey: ["groups"] });
      pushToast({ title: `Deleted "${group.name}"`, tone: "success" });
      onGroupRemoved?.();
    } catch (err) {
      pushToast({ title: "Delete failed", description: extractApiError(err), tone: "error" });
    } finally {
      setBusyAction("");
    }
  };

  return (
    <div className="cu-scroll flex-1 space-y-5 overflow-y-auto p-4">
      {onOpenExpensesTab && (
        <div className="grid grid-cols-2 gap-1 rounded-xl border border-[var(--cu-border)] bg-[var(--cu-surface-elevated)] p-1 text-xs">
          <div className="rounded-lg bg-[var(--cu-accent)] px-3 py-1.5 text-center font-semibold text-white">
            Info &amp; Members
          </div>
          <button
            type="button"
            onClick={onOpenExpensesTab}
            className="inline-flex items-center justify-center gap-1 rounded-lg px-3 py-1.5 font-medium text-[var(--cu-text-muted)] transition hover:bg-[var(--cu-surface-hover)] hover:text-[var(--cu-text)] cursor-pointer"
          >
            <ReceiptIndianRupee className="h-3.5 w-3.5" />
            Expenses
          </button>
        </div>
      )}
      {/* Group overview */}
      <div className="flex flex-col items-center rounded-2xl border border-[var(--cu-border)] bg-[var(--cu-surface-elevated)] p-4 text-center">
        <Avatar name={group.name} isGroup size="xl" />
        {!editing ? (
          <>
            <h4 className="mt-3 text-base font-bold text-[var(--cu-text)]">{group.name}</h4>
            <p className="mt-1 text-xs text-[var(--cu-text-muted)]">
              {group.description || "No group description provided"}
            </p>
            <div className="mt-3 flex items-center gap-2">
              <span className="inline-flex items-center gap-1 rounded-full bg-[var(--cu-accent-soft)] px-2.5 py-0.5 text-[11px] font-semibold text-[var(--cu-accent)]">
                {isOwner ? <Crown className="h-3 w-3" /> : <Shield className="h-3 w-3" />}
                {isOwner ? "OWNER" : "MEMBER"}
              </span>
              {isOwner && (
                <button
                  type="button"
                  onClick={() => {
                    setEditName(group.name || "");
                    setEditDesc(group.description || "");
                    setEditing(true);
                  }}
                  className="text-xs font-medium text-[var(--cu-accent)] hover:underline cursor-pointer"
                >
                  Edit info
                </button>
              )}
            </div>
          </>
        ) : (
          <form onSubmit={handleSaveDetails} className="mt-3 w-full space-y-2 text-left">
            <input
              type="text"
              value={editName}
              onChange={(e) => setEditName(e.target.value)}
              maxLength={100}
              required
              className="w-full rounded-xl border border-[var(--cu-border)] bg-[var(--cu-surface)] px-3 py-1.5 text-sm text-[var(--cu-text)] outline-none focus:border-[var(--cu-accent)]"
            />
            <textarea
              rows={2}
              value={editDesc}
              onChange={(e) => setEditDesc(e.target.value)}
              maxLength={1000}
              placeholder="Group description"
              className="w-full resize-none rounded-xl border border-[var(--cu-border)] bg-[var(--cu-surface)] px-3 py-1.5 text-xs text-[var(--cu-text)] outline-none focus:border-[var(--cu-accent)]"
            />
            <div className="flex justify-end gap-2">
              <Button size="xs" variant="secondary" onClick={() => setEditing(false)}>
                Cancel
              </Button>
              <Button size="xs" type="submit" disabled={busyAction === "save-details"}>
                Save
              </Button>
            </div>
          </form>
        )}
      </div>

      {/* Role & Permissions Matrix */}
      <div className="rounded-xl border border-[var(--cu-border)] bg-[var(--cu-surface-elevated)] p-3.5">
        <p className="text-xs font-semibold uppercase tracking-wider text-[var(--cu-text-subtle)]">
          Group Permissions ({isOwner ? "Owner" : "Member"})
        </p>
        <ul className="mt-2 space-y-1 text-xs text-[var(--cu-text-muted)]">
          <li>• Media View &amp; Upload: Allowed</li>
          <li>• Media Delete Any File: {isOwner ? "Allowed (Owner)" : "Own uploads only"}</li>
          <li>• Location Sharing &amp; Pins: Allowed</li>
          <li>• Manage Invites &amp; Members: {isOwner ? "Allowed (Owner)" : "Owner only"}</li>
        </ul>
      </div>

      {/* Group Storage Quota if available */}
      {storageQuery.data && (
        <div className="rounded-xl border border-[var(--cu-border)] bg-[var(--cu-surface-elevated)] p-3.5">
          <div className="flex items-center justify-between text-xs font-semibold text-[var(--cu-text)]">
            <span className="inline-flex items-center gap-1.5">
              <HardDrive className="h-3.5 w-3.5 text-[var(--cu-accent)]" />
              Storage Quota
            </span>
            <span>
              {formatBytes(storageQuery.data.used_bytes)} / {formatBytes(storageQuery.data.limit_bytes)}
            </span>
          </div>
        </div>
      )}

      {/* Owner Invite Generator */}
      {isOwner && (
        <div className="rounded-xl border border-[var(--cu-border)] bg-[var(--cu-surface-elevated)] p-3.5">
          <h5 className="flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wider text-[var(--cu-text-subtle)]">
            <UserPlus className="h-3.5 w-3.5 text-[var(--cu-accent)]" />
            Invite Members
          </h5>
          <form onSubmit={handleSubmit(onCreateInvitation)} className="mt-2.5 space-y-2.5">
            <select
              {...register("invite_type")}
              className="w-full rounded-xl border border-[var(--cu-border)] bg-[var(--cu-surface)] px-3 py-2 text-xs text-[var(--cu-text)] outline-none focus:border-[var(--cu-accent)]"
            >
              <option value="LINK">Shareable Invite Link</option>
              <option value="EMAIL">Invite by Email</option>
              <option value="PHONE">Invite by Phone</option>
            </select>

            {inviteType !== "LINK" && (
              <div>
                <input
                  type="text"
                  placeholder={inviteType === "EMAIL" ? "teammate@example.com" : "+14155552671"}
                  {...register("recipient")}
                  className="w-full rounded-xl border border-[var(--cu-border)] bg-[var(--cu-surface)] px-3 py-2 text-xs text-[var(--cu-text)] outline-none focus:border-[var(--cu-accent)]"
                />
                {inviteErrors.recipient && (
                  <p className="mt-1 text-[11px] text-[var(--cu-danger)]">{inviteErrors.recipient.message}</p>
                )}
              </div>
            )}

            <Button type="submit" size="xs" disabled={creatingInvite} className="w-full">
              {creatingInvite && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
              Create Invitation
            </Button>
          </form>

          {generatedLink && (
            <div className="mt-3 flex items-center gap-2 rounded-lg border border-[var(--cu-accent)]/30 bg-[var(--cu-accent-soft)] p-2">
              <p className="min-w-0 flex-1 truncate text-[11px] font-mono text-[var(--cu-text)]">
                {generatedLink}
              </p>
              <button
                type="button"
                onClick={handleCopyLink}
                className="rounded-md bg-[var(--cu-surface)] px-2 py-1 text-[11px] font-medium text-[var(--cu-text)] hover:bg-[var(--cu-surface-hover)]"
              >
                {copied ? <Check className="h-3.5 w-3.5 text-[var(--cu-accent)]" /> : <Copy className="h-3.5 w-3.5" />}
              </button>
            </div>
          )}

          {Array.isArray(invitationsQuery.data) && invitationsQuery.data.length > 0 && (
            <div className="mt-3 space-y-1.5 border-t border-[var(--cu-border)] pt-2.5">
              <p className="text-[11px] font-medium text-[var(--cu-text-muted)]">Group Invitations</p>
              {invitationsQuery.data.slice(0, 5).map((inv) => (
                <div
                  key={inv.id}
                  className="flex items-center justify-between gap-2 rounded-lg bg-[var(--cu-surface)] px-2.5 py-1.5 text-[11px]"
                >
                  <div className="min-w-0">
                    <span className="font-semibold text-[var(--cu-text)]">{inv.invite_type}</span>
                    {inv.recipient && (
                      <span className="ml-1.5 truncate text-[var(--cu-text-muted)]">{inv.recipient}</span>
                    )}
                    <span className="ml-1.5 text-[10px] text-[var(--cu-text-subtle)]">({inv.status})</span>
                  </div>
                  {inv.status === "PENDING" && (
                    <button
                      type="button"
                      onClick={() => handleRevoke(inv.id)}
                      title="Revoke invitation"
                      className="text-[var(--cu-danger)] hover:underline cursor-pointer"
                    >
                      <Ban className="h-3.5 w-3.5" />
                    </button>
                  )}
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {/* Members List */}
      <div>
        <h5 className="mb-2 text-xs font-semibold uppercase tracking-wider text-[var(--cu-text-subtle)]">
          Members ({membersQuery.data?.length ?? 0})
        </h5>
        {membersQuery.isLoading ? (
          <div className="space-y-2">
            <Skeleton className="h-11 w-full" />
            <Skeleton className="h-11 w-full" />
          </div>
        ) : (
          <div className="space-y-1.5">
            {(membersQuery.data || []).map((member) => {
              const memberName =
                member.full_name || member.username || member.email || `User ${member.user_id?.slice(0, 8)}`;
              const isSelf = member.user_id === currentUserId;
              return (
                <div
                  key={member.user_id}
                  className="flex items-center justify-between gap-2 rounded-xl border border-[var(--cu-border)] bg-[var(--cu-surface-elevated)] px-3 py-2"
                >
                  <div className="flex min-w-0 items-center gap-2.5">
                    <Avatar src={member.avatar_url} name={memberName} size="sm" />
                    <div className="min-w-0">
                      <p className="truncate text-xs font-semibold text-[var(--cu-text)]">
                        {memberName} {isSelf && "(You)"}
                      </p>
                      <p className="text-[10px] text-[var(--cu-text-muted)]">{member.role}</p>
                    </div>
                  </div>

                  {isOwner && !isSelf && (
                    <div className="flex items-center gap-1">
                      <button
                        type="button"
                        disabled={Boolean(busyAction)}
                        onClick={() => handleTransferOwnership(member.user_id)}
                        title="Transfer ownership"
                        className="rounded-lg p-1.5 text-[var(--cu-text-muted)] hover:bg-[var(--cu-surface)] hover:text-[var(--cu-accent)]"
                      >
                        <Crown className="h-3.5 w-3.5" />
                      </button>
                      <button
                        type="button"
                        disabled={Boolean(busyAction)}
                        onClick={() => handleRemoveMember(member.user_id)}
                        title="Remove member"
                        className="rounded-lg p-1.5 text-[var(--cu-text-muted)] hover:bg-[var(--cu-danger)]/10 hover:text-[var(--cu-danger)]"
                      >
                        <UserMinus className="h-3.5 w-3.5" />
                      </button>
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </div>

      {/* Danger Zone */}
      <div className="space-y-2 border-t border-[var(--cu-border)] pt-4">
        {!isOwner ? (
          <Button
            variant="danger"
            size="sm"
            disabled={busyAction === "leave"}
            onClick={handleLeaveGroup}
            className="w-full"
          >
            <LogOut className="h-4 w-4" />
            Leave Group
          </Button>
        ) : (
          <Button
            variant="danger"
            size="sm"
            disabled={busyAction === "delete"}
            onClick={handleDeleteGroup}
            className="w-full"
          >
            <Trash2 className="h-4 w-4" />
            Delete Group
          </Button>
        )}
      </div>
    </div>
  );
}
