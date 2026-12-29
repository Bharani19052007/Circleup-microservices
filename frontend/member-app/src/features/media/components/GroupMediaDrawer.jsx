import { useRef, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Download, HardDrive, Image as ImageIcon, Loader2, Trash2, Upload } from "lucide-react";
import { Button } from "../../../components/Button";
import { EmptyState } from "../../../components/EmptyState";
import { Skeleton } from "../../../components/Skeleton";
import { mediaService } from "../../../services/mediaService";
import { useUiStore } from "../../../store/uiStore";
import { extractApiError, formatBytes } from "../../../lib/utils";

export function GroupMediaDrawer({
  groupId,
  currentUserId,
  isOwner = false,
  onSelectMedia,
  onUploaded,
}) {
  const queryClient = useQueryClient();
  const pushToast = useUiStore((s) => s.pushToast);
  const fileRef = useRef(null);
  const [uploadProgress, setUploadProgress] = useState(0);
  const [uploading, setUploading] = useState(false);

  const mediaQuery = useQuery({
    queryKey: ["media", "group", groupId],
    queryFn: () => mediaService.getGroupMedia(groupId),
    enabled: Boolean(groupId),
  });

  const usageQuery = useQuery({
    queryKey: ["media", "storage", groupId],
    queryFn: () => mediaService.getGroupStorageUsage(groupId),
    enabled: Boolean(groupId),
  });

  const handleUpload = async (e) => {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file || !groupId) return;

    setUploading(true);
    setUploadProgress(5);
    try {
      const uploaded = await mediaService.uploadImage({
        file,
        groupId,
        onProgress: setUploadProgress,
      });
      await queryClient.invalidateQueries({ queryKey: ["media", "group", groupId] });
      await queryClient.invalidateQueries({ queryKey: ["media", "storage", groupId] });
      pushToast({ title: "Image uploaded", description: file.name, tone: "success" });
      onUploaded?.(uploaded);
    } catch (err) {
      pushToast({ title: "Upload failed", description: extractApiError(err), tone: "error" });
    } finally {
      setUploading(false);
      setUploadProgress(0);
    }
  };

  const handleDownload = async (media) => {
    try {
      const res = await mediaService.getDownloadUrl(media.id);
      if (res?.downloadUrl) {
        window.open(res.downloadUrl, "_blank", "noopener,noreferrer");
      }
    } catch (err) {
      pushToast({ title: "Download failed", description: extractApiError(err), tone: "error" });
    }
  };

  const handleDelete = async (media) => {
    try {
      await mediaService.deleteMedia(media.id);
      await queryClient.invalidateQueries({ queryKey: ["media", "group", groupId] });
      await queryClient.invalidateQueries({ queryKey: ["media", "storage", groupId] });
      pushToast({ title: "Media deleted", tone: "info" });
    } catch (err) {
      pushToast({ title: "Delete failed", description: extractApiError(err), tone: "error" });
    }
  };

  if (!groupId) {
    return (
      <EmptyState
        icon={<ImageIcon className="h-6 w-6" />}
        title="Select a group first"
        description="Group media vaults are scoped by verified group membership."
      />
    );
  }

  return (
    <div className="cu-scroll flex-1 space-y-4 overflow-y-auto p-4">
      <div className="rounded-xl border border-[var(--cu-border)] bg-[var(--cu-surface-elevated)] p-3.5">
        <div className="flex items-center justify-between gap-2">
          <div>
            <p className="flex items-center gap-1.5 text-xs font-semibold text-[var(--cu-text)]">
              <HardDrive className="h-3.5 w-3.5 text-[var(--cu-accent)]" />
              Group Media Vault
            </p>
            <p className="mt-0.5 text-[11px] text-[var(--cu-text-muted)]">
              Used:{" "}
              {usageQuery.data ? `${formatBytes(usageQuery.data.totalBytes)} (${usageQuery.data.totalMB} MB)` : "—"}
            </p>
          </div>

          <Button size="xs" disabled={uploading} onClick={() => fileRef.current?.click()}>
            {uploading ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Upload className="h-3.5 w-3.5" />}
            Upload
          </Button>
          <input
            ref={fileRef}
            type="file"
            accept="image/jpeg,image/png,image/webp"
            className="hidden"
            onChange={handleUpload}
          />
        </div>

        {uploading && (
          <div className="mt-2.5">
            <div className="h-1.5 w-full overflow-hidden rounded-full bg-[var(--cu-surface-hover)]">
              <div
                className="h-full bg-[var(--cu-accent)] transition-all"
                style={{ width: `${uploadProgress}%` }}
              />
            </div>
            <p className="mt-1 text-right text-[10px] text-[var(--cu-text-muted)]">{uploadProgress}%</p>
          </div>
        )}
      </div>

      {mediaQuery.isLoading ? (
        <div className="grid grid-cols-2 gap-2">
          <Skeleton className="h-28 w-full" />
          <Skeleton className="h-28 w-full" />
          <Skeleton className="h-28 w-full" />
          <Skeleton className="h-28 w-full" />
        </div>
      ) : mediaQuery.isError ? (
        <div className="rounded-xl border border-[var(--cu-danger)]/30 bg-[var(--cu-danger)]/10 p-3 text-xs text-[var(--cu-danger)]">
          {extractApiError(mediaQuery.error, "Unable to load media")}
        </div>
      ) : (mediaQuery.data || []).length === 0 ? (
        <EmptyState
          icon={<ImageIcon className="h-6 w-6" />}
          title="No media uploaded yet"
          description="Share JPEG, PNG, or WebP photos with this group."
        />
      ) : (
        <div className="grid grid-cols-2 gap-2.5">
          {mediaQuery.data.map((item) => {
            const canDelete = isOwner || item.uploaded_by === currentUserId;
            return (
              <div
                key={item.id}
                className="group relative overflow-hidden rounded-xl border border-[var(--cu-border)] bg-[var(--cu-surface-elevated)]"
              >
                <button
                  type="button"
                  onClick={() => onSelectMedia?.(item)}
                  className="block h-28 w-full overflow-hidden bg-black/5 cursor-pointer"
                >
                  <img
                    src={item.thumbnailUrl || item.imageUrl}
                    alt={item.file_name}
                    className="h-full w-full object-cover transition group-hover:scale-105"
                  />
                </button>
                <div className="flex items-center justify-between gap-1 px-2 py-1.5">
                  <span className="truncate text-[11px] font-medium text-[var(--cu-text)]">
                    {item.file_name}
                  </span>
                  <div className="flex items-center gap-0.5 shrink-0">
                    <button
                      type="button"
                      onClick={() => handleDownload(item)}
                      title="Download"
                      className="rounded p-1 text-[var(--cu-text-muted)] hover:bg-[var(--cu-surface)] hover:text-[var(--cu-accent)]"
                    >
                      <Download className="h-3.5 w-3.5" />
                    </button>
                    {canDelete && (
                      <button
                        type="button"
                        onClick={() => handleDelete(item)}
                        title="Delete"
                        className="rounded p-1 text-[var(--cu-text-muted)] hover:bg-[var(--cu-danger)]/10 hover:text-[var(--cu-danger)]"
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                      </button>
                    )}
                  </div>
                </div>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
