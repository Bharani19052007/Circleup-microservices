# Agent Handover — CircleUp Group Service

Last updated: 2026-12-26 (Phase 7 — final Group-owned security fixes & release candidate)
Zero secrets, credentials, JWTs, private machine paths, Tailscale IPs, or private logs are recorded in this file.

## 1. Git & Worktree Discovery

- **Main workspace**: `<REPO_ROOT>` (`CircleUp-Group-gRPC`)
- **Original branch**: `feature/group-grpc-integration`
- **Local HEAD**: `7fabfc6d135dd44b6e748ce19776c5689b747442` (`feat(auth): add request ID logging` — **external Auth commit ahead 1 of remote; preserved intact, MUST remain excluded from Group PR.**)
- **Remote Group baseline**: `origin/feature/group-grpc-integration` @ `f72e67ad9c6d9a2d6b2c6457fcb48ac5dcfe81bf`
- **Remote `origin/develop`**: `5f688d4a302276a1c2dfc309906aab5da6c00c6b` (differs from `f72e67a` only in 5 Location `370dea6` files — zero overlap in `proto/`, `services/group-service/`, or `docs/`).
- **Dirty workspace counts**: `modified=31`, `untracked_expanded=33`, `staged=0`, `total=64` (never run `git reset --hard`, `git clean`, `git stash`, or `git add .` / `git add -A`).
- **Clean release worktree (`group-release-p6`)**: Discover exact path via `git worktree list` (detached HEAD at `f72e67a`, **`42` paths**: `40` core + `2` sanitized optional docs `docs/AGENT_HANDOVER.md` and `docs/AUTH_LIFECYCLE_NOTIFICATIONS.md`; mixed docs retain Phase 2+ hunks only; zero `7fabfc6` or teammate changes; `staged=0`).

## 2. Phase 7 Group-Owned Security Fixes (Implemented & Verified)

- **Same-second revocation cutoff (`services/group-service/src/calls/service.js`)**: `evict()` passes `revokeTokenTs = BigInt(nowSec() + 1)` (strictly `>` same-second `token.nbf`, inside LiveKit's `±60s` bound). Legitimate `join` waits boundedly (`MAX_REJOIN_WAIT_MS = 2000`, `503` if exceeded) until `nowSec() >= cutoff`, then **fully re-authorizes** and re-validates call/room state before minting a fresh token. Concurrent eviction during `join` checks `cutoffFor(callId, user) > mintSec` before and after `store.admit()` (revoking & returning `409` on race).
- **Absent-participant revocation & retry**: `leave` calls `evict()` unconditionally (no `listParticipants` skip; stale comment removed in `service.js` and `demo/livekit.yaml`). `sync()` checks disconnected unrevoked admissions and revokes if unauthorized/unverifiable (`authorized_at` guarded). Failed `evict()` entries stay in `pendingRevocations` for retry on `sweep()` and clear on success, fresh `admit()`, or call end.
- **Approved policy unchanged**: `27` REST routes, `22` gRPC contracts, `OWNER`/`MEMBER` start/join/leave, `OWNER`-only end, `VOICE_CALLS` / `VOICE_CALLS+VIDEO_CALLS`, missing flags deny, no Group `ADMIN`, two-stage admission, HMAC membership-generation metadata, `room.auto_create: false`, TTL 60s (max 300s), hardened `requestId.js`.

## 3. Verified Test Evidence

| Check | Result | Executed In |
|---|---|---|
| Pre-fix TDD (`calls.test.mjs` vs Phase 6 `service.js`) | **`20` pass / `10` fail** | **Phase 7** |
| Post-fix `calls.test.mjs` (deterministic clock) | **`30/30` pass** (`0` fail/cancel/skip) | **Phase 7** |
| Clean release worktree (`42` paths) Group-only suite | **`83/83` pass** (`0` fail/cancel/skip) | **Phase 7** |
| LiveKit `v1.14.1` + `redis:7-alpine` AOF Phase 7 matrix | Same-second `orig`/`refr`, absent, repeated monotonic, Node A restart, Redis restart: **`401/401`**; fresh rejoin at `T+1`: **`200/200`** | **Phase 7** |
| `circleup-group-service:rc-p787976ec3` (`docker-smoke.mjs` + recovery probes) | **PASS** (exit `0`, conflict exit `1`, `/health` `200`, bad `x-request-id` sanitized, canary hits `false`, webhook `404`, `stop -t 30` **exit `0`** both paths) | **Phase 7** |
| Chrome WebRTC on Docker Desktop Windows LiveKit `v1.14.1` + Redis | Signaling/webhooks/`freshRejoin` PASS; ICE PC failed (`ConnectionError: could not establish pc connection`, `audio/video: [0,0]`) — native `LIVEKIT_BIN` absent | **Phase 7** |
| Dev regression (with local Auth/Media) / `npm audit` | **`95/95` pass** (Phase 5, pre-P7 tests) / **`0` vulns** (`128` pkgs, Phase 6) | **Phase 5 / 6** |
| Prior native Chrome WebRTC RTP & PostgreSQL 17.12 `016` | Voice/video + **`87,360/76,800`** delayed-webhook refreshed audio + PG `016` pass | **Phase 3** (not rerun) |

## 4. Docker Release Candidates (All Retained Untouched)

- **Final Phase 7 RC**: `circleup-group-service:rc-p787976ec3` — Image ID `sha256:f4f4d5f9c3d4a4a688b8bd03d3d7cc085927933ab75a461df533e241a23f5ea3`, snapshot SHA-256 `87976ec300066255e9e4d3a7704b0ac444c4b9df9a6d437aca12aed9d437475a` (`82` files under `proto/` + `services/group-service/`).
- **Previous RCs retained untouched**: `circleup-group-service:rc-phase4dev2` (`sha256:85fa08a36a1de71d50f698da5b5aa6b66d6436bb01f52002bc642c0feb7de932`), `circleup-group-service:rc-32ab2163592272` (`sha256:c7ecc16d502eab24eb772504756d0925de7436975628ca6fcd44c3337f99418f`).
- **Lab images cached**: `livekit/livekit-server:v1.14.1` (`d5156d09b105`, latest stable as of `2026-12-26`), `redis:7-alpine` (`7f7d30b7fdd0`).

## 5. Runtime Recovery & External Blockers (Common Stack Untouched)

- **Group (`circleup-team-group-service-1`, `1.0.0`, `Restarting (1)`)**: Conflicting `AUTH_TO_GROUP_GRPC_KEY` vs deprecated `AUTH_SERVICE_GRPC_KEY`. Recovery package (`group-recovery-p6`, outside Git) updated to `rc-p787976ec3` (`config --quiet` exit `0`, localhost-only `127.0.0.1:3002`/`50052`, `/app/certs/circleup-ca.pem`, `AUTH_TO_GROUP_GRPC_KEY` only, `LIVEKIT_ENABLED=false`, `stop_grace_period: 30s`).
- **Auth (`circleup-team-auth-user-service-1`, `4b3c0fddffe0`, `Restarting (1)`)**: `ENOENT: ./certs/auth-service.key` (`AUTH_GRPC_ENABLED=true`, only `circleup-ca.pem` mounted). Remote `origin/feature/auth-user` @ `9fb8c07` also needs `GROUP_SERVICE_CA_PATH`, `requestId.js` `req.path` fix, `0.0.0.0` bind rollback, `CheckUserStatus` Group allowlist, `proto/auth.proto` sync, and lifecycle push ([AUTH_LIFECYCLE_NOTIFICATIONS.md](AUTH_LIFECYCLE_NOTIFICATIONS.md) — proposal only, preserves 22-contract inventory).
- **Credential rotation (urgent, unverified)**: Group (`len:42`) and `location-cleanup-worker` (`len:41`, matches Media) hold **different** `SUPABASE_SECRET_KEY` values; worker inherits unused keys from `./services/group-service/.env`. Rotate all exposed keys before recovery; never restore compromised keys.
- **Media (`cf02df7`) & Location (`370dea6`)**: Remote Media insecure (`DeleteGroupMedia` stays disconnected); `StopMemberLocation` lacks membership-generation guard.
- **Remaining LiveKit limits (keep `LIVEKIT_ENABLED=false`)**: Pre-notification blind window (Auth push unimplemented), single-process `minValidNbf`/`pendingRevocations` (cross-replica same-second clients should retry after 1–2s), NTP clock skew (`>1s`), WSS `?access_token=` log redaction across APISIX/NGINX/LiveKit error sinks, and unverified native RTP replay after Phase 7 fixes.
- **DB readiness**: Migrations `015` and `016` remain **unapplied**; DB owner must run `docs/016_call_prerequisites.sql` (read-only transaction, rolls back) and share redacted findings from `circleup-readonly-schema-audit.sql`.

## 6. Exact Next Action

Approve: (1) creating `release/group-calling-p6` from `f72e67a` in the clean worktree and running the 3 selective commits (`40` core + `2` optional sanitized docs, `7fabfc6` excluded); (2) coordinated credential rotation + Group recovery execution using `rc-p787976ec3`; (3) Auth hand-off fixes + `NotifyAccountLifecycle` review; (4) DB-owner read-only audit and `015`/`016` DDL timing; (5) native/non-NAT Chrome RTP replay test.
