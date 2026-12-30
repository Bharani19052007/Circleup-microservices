import { useCallback, useEffect, useRef, useState } from "react";
import { Room, RoomEvent, Track, ConnectionState } from "livekit-client";
import {
  PhoneCall,
  PhoneOff,
  Video,
  VideoOff,
  Mic,
  MicOff,
  Users,
  Wifi,
  AlertTriangle,
  Loader2,
  ShieldAlert,
} from "lucide-react";
import { Modal } from "./Modal";
import { Button } from "./Button";
import { callService } from "../services/callService";

const PERMISSION_WAIT_MS = 10_000;

function formatApiError(error, fallback) {
  const status = error?.response?.status;
  const serverMsg = error?.response?.data?.message;
  if (status === 404 && !serverMsg) {
    return "Calling service is currently disabled on this server.";
  }
  if (status === 403) {
    return serverMsg || "Calling is not enabled or you do not have permission.";
  }
  if (status === 409) {
    return serverMsg || "This call is no longer active or another call is in progress.";
  }
  if (status === 503) {
    return serverMsg || "Calling is temporarily unavailable. Please retry.";
  }
  return serverMsg || error?.message || fallback;
}

function collectParticipants(room) {
  if (!room) return [];
  const entries = [];
  if (room.localParticipant) {
    entries.push({
      id: room.localParticipant.identity || "local",
      name: "You",
      isLocal: true,
      isSpeaking: room.localParticipant.isSpeaking,
      micEnabled: room.localParticipant.isMicrophoneEnabled,
      camEnabled: room.localParticipant.isCameraEnabled,
    });
  }
  for (const p of room.remoteParticipants.values()) {
    entries.push({
      id: p.identity || p.sid,
      name: p.identity ? `Member ${p.identity.slice(0, 6)}` : "Member",
      isLocal: false,
      isSpeaking: p.isSpeaking,
      micEnabled: p.isMicrophoneEnabled,
      camEnabled: p.isCameraEnabled,
    });
  }
  return entries;
}

export function LiveKitCallModal({
  open,
  mode = "voice",
  groupId = null,
  chatName = "",
  isGroup = false,
  initialActiveCall = null,
  onClose,
  onCallStateChanged,
}) {
  const [phase, setPhase] = useState("idle"); // idle | connecting | awaiting_permission | connected | reconnecting | ended | error
  const [session, setSession] = useState(initialActiveCall);
  const [errorMsg, setErrorMsg] = useState("");
  const [micEnabled, setMicEnabled] = useState(false);
  const [camEnabled, setCamEnabled] = useState(false);
  const [participants, setParticipants] = useState([]);
  const [mediaNotice, setMediaNotice] = useState("");
  const [hasRemoteVideo, setHasRemoteVideo] = useState(false);
  const [audioPlaybackBlocked, setAudioPlaybackBlocked] = useState(false);

  const roomRef = useRef(null);
  const sessionRef = useRef(null);
  const localVideoRef = useRef(null);
  const remoteVideoRef = useRef(null);
  const remoteAudioContainerRef = useRef(null);
  const permTimerRef = useRef(null);
  const mountedRef = useRef(true);

  const clearPermTimer = useCallback(() => {
    if (permTimerRef.current) {
      clearTimeout(permTimerRef.current);
      permTimerRef.current = null;
    }
  }, []);

  const detachMediaElements = useCallback(() => {
    if (localVideoRef.current) {
      localVideoRef.current.srcObject = null;
    }
    if (remoteVideoRef.current) {
      remoteVideoRef.current.srcObject = null;
    }
    if (remoteAudioContainerRef.current) {
      remoteAudioContainerRef.current.innerHTML = "";
    }
    setHasRemoteVideo(false);
  }, []);

  const disconnectRoom = useCallback(async (updateState = true) => {
    clearPermTimer();
    const room = roomRef.current;
    roomRef.current = null;
    if (localVideoRef.current) localVideoRef.current.srcObject = null;
    if (remoteVideoRef.current) remoteVideoRef.current.srcObject = null;
    if (remoteAudioContainerRef.current) remoteAudioContainerRef.current.innerHTML = "";
    if (room) {
      try {
        await room.disconnect(true);
      } catch {
        // Ignore teardown errors
      }
    }
    if (updateState) {
      setHasRemoteVideo(false);
      setAudioPlaybackBlocked(false);
      setMicEnabled(false);
      setCamEnabled(false);
      setParticipants([]);
    }
  }, [clearPermTimer]);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      void disconnectRoom(false);
    };
  }, [disconnectRoom]);

  useEffect(() => {
    if (!open) {
      sessionRef.current = null;
      return;
    }
    sessionRef.current = initialActiveCall;
  }, [open, initialActiveCall]);

  const syncParticipants = useCallback((room) => {
    if (!mountedRef.current || !room) return;
    setParticipants(collectParticipants(room));
    if (room.localParticipant) {
      setMicEnabled(Boolean(room.localParticipant.isMicrophoneEnabled));
      setCamEnabled(Boolean(room.localParticipant.isCameraEnabled));
    }
  }, []);

  const attachLocalTracks = useCallback((room) => {
    const el = localVideoRef.current;
    if (!el || !room?.localParticipant) return;
    const camPub = room.localParticipant.getTrackPublication(Track.Source.Camera);
    if (camPub?.track) {
      camPub.track.attach(el);
    } else {
      el.srcObject = null;
    }
  }, []);

  useEffect(() => {
    if (phase === "connected" && camEnabled && roomRef.current) {
      attachLocalTracks(roomRef.current);
    }
  }, [phase, camEnabled, attachLocalTracks]);

  const activateMediaIfPermitted = useCallback(async (room, callType) => {
    const perms = room?.localParticipant?.permissions;
    if (!perms?.canPublish || !perms?.canSubscribe) {
      return false;
    }
    clearPermTimer();
    if (mountedRef.current) {
      setPhase("connected");
      setMediaNotice("");
    }
    try {
      await room.localParticipant.setMicrophoneEnabled(true);
    } catch (err) {
      if (mountedRef.current) {
        const reason = err?.name ? ` (${err.name})` : "";
        setMediaNotice(`Microphone access denied or unavailable${reason}. Check browser permissions.`);
      }
    }
    if (callType === "video") {
      try {
        await room.localParticipant.setCameraEnabled(true);
        if (mountedRef.current) {
          attachLocalTracks(room);
        }
      } catch (err) {
        if (mountedRef.current) {
          const reason = err?.name ? ` (${err.name})` : "";
          setMediaNotice((prev) =>
            prev || `Camera access denied or unavailable${reason}. Continuing with audio only.`
          );
        }
      }
    }
    syncParticipants(room);
    return true;
  }, [clearPermTimer, attachLocalTracks, syncParticipants]);

  const connectWithSession = useCallback(async (targetCall) => {
    if (!groupId || !targetCall?.id) return;
    setErrorMsg("");
    setMediaNotice("");
    setPhase("connecting");

    let joinData;
    try {
      // Token stays strictly in this local variable / SDK memory — never persisted to Web Storage.
      joinData = await callService.joinCall(groupId, targetCall.id);
    } catch (error) {
      if (mountedRef.current) {
        setPhase("error");
        setErrorMsg(formatApiError(error, "Unable to join call."));
      }
      return;
    }

    const activeSession = joinData?.call || targetCall;
    sessionRef.current = activeSession;
    if (mountedRef.current) {
      setSession(activeSession);
      onCallStateChanged?.(activeSession);
    }

    const room = new Room({ adaptiveStream: true, dynacast: true });
    roomRef.current = room;
    let mediaActivated = false;
    let mediaActivating = false;

    const tryActivateMedia = async () => {
      if (mediaActivated || mediaActivating) return mediaActivated;
      const perms = room.localParticipant?.permissions;
      if (!perms?.canPublish || !perms?.canSubscribe) return false;
      mediaActivating = true;
      try {
        const ok = await activateMediaIfPermitted(room, activeSession.call_type);
        if (ok) mediaActivated = true;
        return ok;
      } finally {
        mediaActivating = false;
      }
    };

    room.on(RoomEvent.ParticipantPermissionsChanged, () => {
      if (!mediaActivated && !mediaActivating) {
        void tryActivateMedia();
      }
    });

    room.on(RoomEvent.AudioPlaybackStatusChanged, () => {
      if (mountedRef.current) {
        setAudioPlaybackBlocked(!room.canPlaybackAudio);
      }
    });

    room.on(RoomEvent.TrackSubscribed, (track) => {
      if (track.kind === Track.Kind.Audio && remoteAudioContainerRef.current) {
        const audioEl = track.attach();
        audioEl.autoplay = true;
        audioEl.playsInline = true;
        remoteAudioContainerRef.current.appendChild(audioEl);
        const playPromise = audioEl.play?.();
        if (playPromise && typeof playPromise.catch === "function") {
          playPromise.catch(() => {
            if (mountedRef.current) setAudioPlaybackBlocked(true);
          });
        }
      } else if (track.kind === Track.Kind.Video && remoteVideoRef.current) {
        track.attach(remoteVideoRef.current);
        if (mountedRef.current) setHasRemoteVideo(true);
      }
      syncParticipants(room);
    });

    room.on(RoomEvent.TrackUnsubscribed, (track) => {
      track.detach();
      if (track.kind === Track.Kind.Video && mountedRef.current) {
        setHasRemoteVideo(false);
      }
      syncParticipants(room);
    });

    room.on(RoomEvent.LocalTrackPublished, (pub) => {
      if (pub?.source === Track.Source.Camera) {
        attachLocalTracks(room);
      }
      syncParticipants(room);
    });
    room.on(RoomEvent.LocalTrackUnpublished, (pub) => {
      if (pub?.source === Track.Source.Camera) {
        attachLocalTracks(room);
      }
      syncParticipants(room);
    });
    room.on(RoomEvent.ParticipantConnected, () => syncParticipants(room));
    room.on(RoomEvent.ParticipantDisconnected, () => syncParticipants(room));
    room.on(RoomEvent.ActiveSpeakersChanged, () => syncParticipants(room));
    room.on(RoomEvent.TrackMuted, () => syncParticipants(room));
    room.on(RoomEvent.TrackUnmuted, () => syncParticipants(room));
    room.on(RoomEvent.ConnectionStateChanged, (state) => {
      if (!mountedRef.current) return;
      if (state === ConnectionState.Reconnecting) {
        setPhase("reconnecting");
      } else if (state === ConnectionState.Connected && mediaActivated) {
        setPhase("connected");
      }
    });
    room.on(RoomEvent.Disconnected, () => {
      clearPermTimer();
      detachMediaElements();
      if (!mountedRef.current) return;
      setMicEnabled(false);
      setCamEnabled(false);
      setAudioPlaybackBlocked(false);
      setParticipants([]);
      if (roomRef.current === room) {
        roomRef.current = null;
        sessionRef.current = null;
        setSession(null);
        onCallStateChanged?.(null);
        setPhase((cur) => (cur === "error" ? "error" : "ended"));
      }
    });

    try {
      const { url, token } = joinData;
      joinData = null;
      await room.connect(url, token);
      if (typeof room.startAudio === "function") {
        void room.startAudio()
          .then(() => {
            if (mountedRef.current) setAudioPlaybackBlocked(!room.canPlaybackAudio);
          })
          .catch(() => {
            if (mountedRef.current) setAudioPlaybackBlocked(true);
          });
      }

      syncParticipants(room);
      const granted = await tryActivateMedia();
      if (granted) {
        mediaActivated = true;
      } else if (!mediaActivating && mountedRef.current) {
        setPhase("awaiting_permission");
        permTimerRef.current = setTimeout(async () => {
          if (!mediaActivated && roomRef.current === room) {
            await disconnectRoom();
            if (mountedRef.current) {
              setPhase("error");
              setErrorMsg("Call admission expired or was revoked before media was authorized.");
            }
          }
        }, PERMISSION_WAIT_MS);
      }
    } catch (error) {
      await disconnectRoom();
      if (mountedRef.current) {
        setPhase("error");
        const msg = String(error?.message || "");
        if (/revoked|expired|invalid token|401/i.test(msg)) {
          setErrorMsg("Call token expired or was revoked. Request a fresh join to retry.");
        } else {
          setErrorMsg(msg || "Unable to connect to the LiveKit signaling or media server.");
        }
      }
    }
  }, [groupId, activateMediaIfPermitted, attachLocalTracks, clearPermTimer, detachMediaElements, disconnectRoom, onCallStateChanged, syncParticipants]);

  const handleStartOrJoin = async () => {
    if (!groupId) return;
    setErrorMsg("");
    setPhase("connecting");
    try {
      let target = await callService.getActiveCall(groupId);
      if (!target) {
        const callType = mode === "video" ? "video" : "voice";
        target = await callService.startCall(groupId, callType);
      }
      await connectWithSession(target);
    } catch (error) {
      if (error?.response?.status === 409) {
        // Another member may have started first — refresh active and retry join cleanly.
        try {
          const existing = await callService.getActiveCall(groupId);
          if (existing) {
            await connectWithSession(existing);
            return;
          }
        } catch {
          // Fall through to error message
        }
      }
      if (mountedRef.current) {
        setPhase("error");
        setErrorMsg(formatApiError(error, "Unable to start call."));
      }
    }
  };

  const handleToggleMic = async () => {
    const room = roomRef.current;
    if (!room?.localParticipant) return;
    try {
      const next = !micEnabled;
      await room.localParticipant.setMicrophoneEnabled(next);
      syncParticipants(room);
    } catch {
      setMediaNotice("Microphone permission denied.");
    }
  };

  const handleToggleCam = async () => {
    const room = roomRef.current;
    if (!room?.localParticipant || session?.call_type !== "video") return;
    try {
      const next = !camEnabled;
      await room.localParticipant.setCameraEnabled(next);
      attachLocalTracks(room);
      syncParticipants(room);
    } catch {
      setMediaNotice("Camera permission denied.");
    }
  };

  const handleEnableAudio = async () => {
    const room = roomRef.current;
    if (!room) return;
    try {
      if (typeof room.startAudio === "function") {
        await room.startAudio();
      }
      if (remoteAudioContainerRef.current) {
        for (const el of remoteAudioContainerRef.current.querySelectorAll("audio")) {
          await el.play?.().catch(() => {});
        }
      }
      setAudioPlaybackBlocked(!room.canPlaybackAudio);
    } catch {
      setAudioPlaybackBlocked(true);
    }
  };

  const handleLeave = async () => {
    const active = sessionRef.current;
    await disconnectRoom();
    if (groupId && active?.id && active.status === "active") {
      try {
        await callService.leaveCall(groupId, active.id);
      } catch {
        // Always release local devices even if leave HTTP fails
      }
    }
    setPhase("idle");
    onCallStateChanged?.(null);
    onClose?.();
  };

  const handleEndAll = async () => {
    const active = sessionRef.current;
    if (!groupId || !active?.id || !active?.can_end) return;
    try {
      await callService.endCall(groupId, active.id);
      await disconnectRoom();
      setSession(null);
      sessionRef.current = null;
      setPhase("ended");
      onCallStateChanged?.(null);
    } catch (error) {
      setErrorMsg(formatApiError(error, "Unable to end call for everyone."));
    }
  };

  const activeType = session?.call_type || (mode === "video" ? "video" : "voice");
  const isConnectedUi = phase === "connected" || phase === "reconnecting" || phase === "awaiting_permission";

  return (
    <Modal
      open={open}
      onClose={handleLeave}
      title={activeType === "video" ? "Group Video Call" : "Group Voice Call"}
      subtitle={chatName ? `Group: ${chatName}` : undefined}
    >
      {!isGroup ? (
        <div className="flex flex-col items-center py-2 text-center">
          <div className="mb-3 flex h-12 w-12 items-center justify-center rounded-2xl bg-[var(--cu-accent-soft)] text-[var(--cu-accent)]">
            {mode === "video" ? <Video className="h-6 w-6" /> : <PhoneCall className="h-6 w-6" />}
          </div>
          <p className="text-sm text-[var(--cu-text)]">
            Voice and video calling is currently enabled for CircleUp Groups.
          </p>
          <p className="mt-1.5 text-xs text-[var(--cu-text-muted)]">
            Open a group conversation to start or join a LiveKit call.
          </p>
          <Button onClick={onClose} className="mt-5 w-full">
            Got it
          </Button>
        </div>
      ) : (
        <div className="flex flex-col gap-3">
          {/* Status badge */}
          <div className="flex items-center justify-between rounded-xl border border-[var(--cu-border)] bg-[var(--cu-surface)] px-3 py-2 text-xs">
            <span className="inline-flex items-center gap-1.5 font-medium text-[var(--cu-text)]">
              {phase === "connecting" || phase === "awaiting_permission" ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin text-[var(--cu-accent)]" />
              ) : (
                <Wifi className="h-3.5 w-3.5 text-[var(--cu-accent)]" />
              )}
              {phase === "idle" && (session ? "Active call available" : "Ready to start")}
              {phase === "connecting" && "Joining secure room..."}
              {phase === "awaiting_permission" && "Waiting for server media authorization..."}
              {phase === "connected" && "Connected"}
              {phase === "reconnecting" && "Reconnecting..."}
              {phase === "ended" && "Call ended"}
              {phase === "error" && "Connection failed"}
            </span>
            <span className="inline-flex items-center gap-1 text-[var(--cu-text-muted)]">
              <Users className="h-3.5 w-3.5" />
              {participants.length}
            </span>
          </div>

          {errorMsg && (
            <div className="flex items-start gap-2 rounded-xl border border-red-500/30 bg-red-500/10 p-3 text-xs text-red-600 dark:text-red-400">
              <ShieldAlert className="mt-0.5 h-4 w-4 shrink-0" />
              <span>{errorMsg}</span>
            </div>
          )}

          {mediaNotice && (
            <div className="flex items-start gap-2 rounded-xl border border-amber-500/30 bg-amber-500/10 p-2.5 text-xs text-amber-700 dark:text-amber-300">
              <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
              <span>{mediaNotice}</span>
            </div>
          )}

          {isConnectedUi && audioPlaybackBlocked && (
            <Button variant="secondary" onClick={handleEnableAudio} className="w-full text-xs">
              Enable Audio
            </Button>
          )}

          {/* Hidden remote audio container */}
          <div ref={remoteAudioContainerRef} className="hidden" aria-hidden="true" />

          {/* Video stage */}
          {activeType === "video" && isConnectedUi && (
            <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
              <div className="relative aspect-video overflow-hidden rounded-xl bg-black/80">
                <video
                  ref={remoteVideoRef}
                  autoPlay
                  playsInline
                  className="h-full w-full object-cover"
                />
                {!hasRemoteVideo && (
                  <span className="absolute inset-0 flex items-center justify-center text-xs text-white/70">
                    Waiting for peer video...
                  </span>
                )}
              </div>
              <div className="relative aspect-video overflow-hidden rounded-xl bg-black/70">
                <video
                  ref={localVideoRef}
                  autoPlay
                  playsInline
                  muted
                  className="h-full w-full object-cover"
                />
                {!camEnabled && (
                  <span className="absolute inset-0 flex items-center justify-center text-xs text-white/70">
                    Camera off
                  </span>
                )}
                <span className="absolute bottom-1.5 left-1.5 rounded bg-black/60 px-1.5 py-0.5 text-[10px] text-white">
                  You
                </span>
              </div>
            </div>
          )}

          {/* Participants list */}
          {participants.length > 0 && (
            <ul className="max-h-32 space-y-1 overflow-y-auto rounded-xl border border-[var(--cu-border)] p-2 text-xs">
              {participants.map((p) => (
                <li
                  key={p.id}
                  className="flex items-center justify-between rounded-lg px-2 py-1 text-[var(--cu-text)]"
                >
                  <span className={p.isSpeaking ? "font-semibold text-[var(--cu-accent)]" : ""}>
                    {p.name}
                  </span>
                  <span className="inline-flex items-center gap-1.5 text-[var(--cu-text-muted)]">
                    {p.micEnabled ? <Mic className="h-3.5 w-3.5" /> : <MicOff className="h-3.5 w-3.5 text-red-500" />}
                    {activeType === "video" &&
                      (p.camEnabled ? <Video className="h-3.5 w-3.5" /> : <VideoOff className="h-3.5 w-3.5 text-red-500" />)}
                  </span>
                </li>
              ))}
            </ul>
          )}

          {/* Controls */}
          {!isConnectedUi ? (
            <div className="flex gap-2">
              <Button onClick={handleStartOrJoin} disabled={phase === "connecting"} className="flex-1">
                {session ? "Join Active Call" : activeType === "video" ? "Start Video Call" : "Start Voice Call"}
              </Button>
              <Button variant="secondary" onClick={onClose}>
                Close
              </Button>
            </div>
          ) : (
            <div className="flex flex-wrap items-center justify-center gap-2 pt-1">
              <Button
                variant={micEnabled ? "secondary" : "primary"}
                onClick={handleToggleMic}
                aria-label={micEnabled ? "Mute microphone" : "Unmute microphone"}
              >
                {micEnabled ? <Mic className="h-4 w-4" /> : <MicOff className="h-4 w-4" />}
              </Button>
              {activeType === "video" && (
                <Button
                  variant={camEnabled ? "secondary" : "primary"}
                  onClick={handleToggleCam}
                  aria-label={camEnabled ? "Disable camera" : "Enable camera"}
                >
                  {camEnabled ? <Video className="h-4 w-4" /> : <VideoOff className="h-4 w-4" />}
                </Button>
              )}
              <Button variant="secondary" onClick={handleLeave} aria-label="Leave call">
                <PhoneOff className="mr-1.5 h-4 w-4" /> Leave
              </Button>
              {session?.can_end && (
                <Button onClick={handleEndAll} className="bg-red-600 text-white hover:bg-red-700">
                  End for All
                </Button>
              )}
            </div>
          )}
        </div>
      )}
    </Modal>
  );
}
