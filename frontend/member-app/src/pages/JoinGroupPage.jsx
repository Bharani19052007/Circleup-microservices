import { useState } from "react";
import { Link, useNavigate, useSearchParams } from "react-router-dom";
import { CheckCircle2, Link2, Loader2 } from "lucide-react";
import { AuthLayout } from "../layouts/AuthLayout";
import { Button } from "../components/Button";
import { groupService } from "../services/groupService";
import { extractApiError } from "../lib/utils";
import { useUiStore } from "../store/uiStore";

export function JoinGroupPage() {
  const [searchParams] = useSearchParams();
  const navigate = useNavigate();
  const setActiveChatId = useUiStore((s) => s.setActiveChatId);
  const token = searchParams.get("token") || "";
  const [status, setStatus] = useState(token ? "idle" : "error");
  const [message, setMessage] = useState(token ? "" : "No invitation token provided in link.");
  const [joinedGroupId, setJoinedGroupId] = useState(null);

  const handleJoin = async () => {
    if (!token) {
      setStatus("error");
      setMessage("Invitation token is missing from this URL.");
      return;
    }
    setStatus("loading");
    setMessage("");
    try {
      const res = await groupService.joinByLink(token);
      setJoinedGroupId(res?.group_id || null);
      setStatus("success");
      setMessage("You have joined the CircleUp group!");
    } catch (err) {
      setStatus("error");
      setMessage(extractApiError(err, "Unable to join group with this link."));
    }
  };

  return (
    <AuthLayout title="Group Invitation" subtitle="Accept the CircleUp group invitation using your authenticated account.">
      <div className="space-y-4">
        {status === "error" && (
          <div className="rounded-xl border border-[var(--cu-danger)]/30 bg-[var(--cu-danger)]/10 px-4 py-3 text-sm text-[var(--cu-danger)]">
            {message}
          </div>
        )}
        {status === "success" && (
          <div className="space-y-3 rounded-xl border border-[var(--cu-accent)]/30 bg-[var(--cu-accent-soft)] p-4">
            <div className="flex items-center gap-2 text-[var(--cu-accent)] font-semibold text-sm">
              <CheckCircle2 className="h-5 w-5" />
              <span>{message}</span>
            </div>
            <Button
              onClick={() => {
                if (joinedGroupId) setActiveChatId(joinedGroupId);
                navigate("/app", { replace: true });
              }}
              className="w-full"
            >
              Open group in workspace
            </Button>
          </div>
        )}

        {status !== "success" && (
          <>
            <p className="text-sm text-[var(--cu-text-muted)]">
              Click below to redeem your single-use group invitation link.
            </p>
            <Button onClick={handleJoin} disabled={!token || status === "loading"} className="w-full">
              {status === "loading" ? <Loader2 className="h-4 w-4 animate-spin" /> : <Link2 className="h-4 w-4" />}
              Join CircleUp Group
            </Button>
          </>
        )}

        <div className="text-center pt-2">
          <Link to="/app" className="text-sm font-medium text-[var(--cu-accent)] hover:underline">
            Return to workspace
          </Link>
        </div>
      </div>
    </AuthLayout>
  );
}
