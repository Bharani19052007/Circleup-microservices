import { useState } from "react";
import { useForm } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { useQueryClient } from "@tanstack/react-query";
import { Loader2, UsersRound } from "lucide-react";
import { Modal } from "../../../components/Modal";
import { Button } from "../../../components/Button";
import { createGroupSchema } from "../../../lib/validators";
import { groupService } from "../../../services/groupService";
import { useUiStore } from "../../../store/uiStore";
import { extractApiError } from "../../../lib/utils";

export function CreateGroupModal({ open, onClose, onCreated }) {
  const queryClient = useQueryClient();
  const pushToast = useUiStore((s) => s.pushToast);
  const [serverError, setServerError] = useState("");

  const {
    register,
    handleSubmit,
    reset,
    formState: { errors, isSubmitting },
  } = useForm({
    resolver: zodResolver(createGroupSchema),
    defaultValues: { name: "", description: "" },
  });

  const onSubmit = async (values) => {
    setServerError("");
    try {
      const group = await groupService.createGroup({
        name: values.name,
        description: values.description || undefined,
      });
      await queryClient.invalidateQueries({ queryKey: ["groups"] });
      pushToast({ title: "Group created", description: `"${group.name}" is ready.`, tone: "success" });
      reset();
      onCreated?.(group);
      onClose();
    } catch (err) {
      setServerError(extractApiError(err, "Unable to create group"));
    }
  };

  return (
    <Modal open={open} onClose={onClose} title="Create a CircleUp Group" subtitle="You will automatically be assigned as the group OWNER.">
      <form onSubmit={handleSubmit(onSubmit)} className="space-y-4">
        {serverError && (
          <div className="rounded-xl border border-[var(--cu-danger)]/30 bg-[var(--cu-danger)]/10 px-3 py-2 text-xs text-[var(--cu-danger)]">
            {serverError}
          </div>
        )}

        <div>
          <label htmlFor="grp-name" className="mb-1 block text-xs font-semibold text-[var(--cu-text)]">
            Group name
          </label>
          <input
            id="grp-name"
            type="text"
            placeholder="e.g. Weekend Hike Crew"
            {...register("name")}
            className="w-full rounded-xl border border-[var(--cu-border)] bg-[var(--cu-surface-elevated)] px-3.5 py-2.5 text-sm text-[var(--cu-text)] outline-none focus:border-[var(--cu-accent)]"
          />
          {errors.name && <p className="mt-1 text-xs text-[var(--cu-danger)]">{errors.name.message}</p>}
        </div>

        <div>
          <label htmlFor="grp-desc" className="mb-1 block text-xs font-semibold text-[var(--cu-text)]">
            Description <span className="font-normal text-[var(--cu-text-subtle)]">(optional)</span>
          </label>
          <textarea
            id="grp-desc"
            rows={3}
            placeholder="What is this group for?"
            {...register("description")}
            className="w-full resize-none rounded-xl border border-[var(--cu-border)] bg-[var(--cu-surface-elevated)] px-3.5 py-2 text-sm text-[var(--cu-text)] outline-none focus:border-[var(--cu-accent)]"
          />
          {errors.description && (
            <p className="mt-1 text-xs text-[var(--cu-danger)]">{errors.description.message}</p>
          )}
        </div>

        <div className="flex justify-end gap-2 pt-2">
          <Button variant="secondary" onClick={onClose}>
            Cancel
          </Button>
          <Button type="submit" disabled={isSubmitting}>
            {isSubmitting ? <Loader2 className="h-4 w-4 animate-spin" /> : <UsersRound className="h-4 w-4" />}
            Create Group
          </Button>
        </div>
      </form>
    </Modal>
  );
}
