# Proposed Auth-to-Group Account Lifecycle Notification Contract

Status: **PROPOSAL ONLY — NOT IMPLEMENTED, NOT PART OF THE CURRENT 22-CONTRACT INVENTORY**
Last updated: 2026-12-26 (Phase 6 — durable eviction-recovery review & corrected LiveKit `v1.14.1` findings)
Owners: Auth (`origin/feature/auth-user` @ `9fb8c07`) + Group (`feature/group-grpc-integration`)

> **Important:** Do **not** add an unapproved public HTTP endpoint or silently expand the existing 22-contract gRPC inventory. This document proposes an internal, directional-auth gRPC RPC for explicit owner review before any proto or server changes are applied.

---

## 1. Why This Contract Is Needed

Self-hosted LiveKit `v1.14.1` `token_revocation` + `revokeTokenTs` rejects previously issued/refreshed tokens (including for **already-absent** participants when explicit `revokeTokenTs` is passed — verified in Phase 6) **only after** Group learns of an account suspension or deletion and calls `RemoveParticipant`. Without a push notification from Auth, Group remains blind until a REST request hits `authorize()`, a webhook fires, or the 30-second `sweep()` runs — leaving refreshed media-bearing tokens usable during that window. (Also note: `v1.14.1` uses strict `revokeTokenTs > token.nbf`, so tokens minted in the same Unix second as `evict()` require a `+1s` cutoff within the server's `±60s` bound.)

## 2. Transport Evaluation: Internal gRPC RPC vs Public REST

| Criterion | Dedicated Internal gRPC RPC (`NotifyAccountLifecycle`) | Internal REST POST |
|---|---|---|
| Existing stack fit | Reuses Group TLS gRPC server (`:50052`), `circleup-ca.pem`, `AUTH_TO_GROUP_GRPC_KEY`, and `x-service-name: auth-user-service` | Requires separating internal-only route from APISIX public ingress |
| Allowlist enforcement | Strict explicit path allowlist in `grpc.auth.js` (no user JWT required; **never** grant Auth room control) | Must block at gateway + verify directional secret |
| Proto contract safety | Typed protobuf schema; zero query-string tokens | JSON schema drift risk |

**Recommendation:** Add one **internal service-only gRPC RPC** on `circleup.group.v1.GroupService` (expanding the inventory from 22 → 23 **only after approval**), keeping existing Auth-to-Group 6-RPC allowlist separate from this notification path and never exposing it through APISIX or Tailscale Serve.

## 3. Proposed Protobuf Addition (Review Draft — Do Not Merge Into `proto/group.proto` Yet)

```protobuf
// Draft addition to circleup.group.v1.GroupService (service-only; NO user JWT).
// Caller MUST authenticate as "auth-user-service" with distinct AUTH_TO_GROUP_GRPC_KEY over TLS.

enum AccountLifecycleStatus {
  ACCOUNT_LIFECYCLE_STATUS_UNSPECIFIED = 0;
  ACCOUNT_LIFECYCLE_ACTIVE = 1;
  ACCOUNT_LIFECYCLE_SUSPENDED = 2;
  ACCOUNT_LIFECYCLE_DELETED = 3;
}

message NotifyAccountLifecycleRequest {
  string event_id = 1;               // UUID v4 generated once by Auth outbox
  string user_id = 2;                // Target user UUID
  AccountLifecycleStatus status = 3; // SUSPENDED or DELETED (ACTIVE never grants call admission)
  int64 account_version = 4;         // Strictly monotonic per-user version >= 1
  string occurred_at = 5;            // RFC 3339 UTC timestamp
}

message NotifyAccountLifecycleResponse {
  bool accepted = 1;                 // true when durably recorded (including idempotent duplicate)
  bool duplicate = 2;                // true if event_id already processed
  bool stale = 3;                    // true if account_version < stored version (ignored safely)
}
```

## 4. Security & Reliability Requirements

1. **Auth-side requirements (Auth owner):**
   - Persist events in an **Auth transactional outbox** committed atomically with the `public.profiles` suspension/deletion update (never fire-and-forget inside request handlers).
   - Assign a unique `event_id` (UUID) and strictly increasing per-user `account_version` (integer sequence or row-locked counter on `public.profiles`).
   - Send over one-way TLS verified against `circleup-ca.pem` (`DNS:group-service`), `x-service-name: auth-user-service`, `x-service-key: <AUTH_TO_GROUP_GRPC_KEY>`, **no** `authorization` bearer header, 5s deadline.
   - Retry with exponential backoff on `UNAVAILABLE`, `DEADLINE_EXCEEDED`, `RESOURCE_EXHAUSTED`, and `INTERNAL`; treat `accepted=true` (including `duplicate=true` / `stale=true`) as durable delivery acknowledgement.
   - **Also prerequisite:** Allow `group-service` (`GROUP_TO_AUTH_GRPC_KEY`) to call `AuthService/CheckUserStatus`, synchronize canonical `proto/auth.proto`, and harden Auth's `requestId.js` (`req.originalUrl` → `req.path`).
2. **Group-side requirements (Group owner — after approval):**
   - **Never grant access from a notification:** `ACTIVE` events update monotonic version only; call admission always re-verifies `CheckUserStatus`, membership, and features.
   - **Input validation:** Validate `event_id` and `user_id` as strict UUIDs, `status` in enum (`SUSPENDED`/`DELETED`/`ACTIVE`), `account_version >= 1`, `occurred_at` valid ISO-8601 UTC. Reject malformed inputs with `INVALID_ARGUMENT`.
   - **Idempotency, ordering & durable eviction store:** Proposed table `group_service.account_lifecycle_events` (`event_id` PK, `user_id`, `account_version`, `status`, `occurred_at`, `eviction_status` CHECK IN (`'PENDING'`, `'COMPLETED'`), `eviction_attempts`, `last_error_code`, `received_at`, `completed_at`, `next_retry_at`) and per-user watermark `group_service.account_lifecycle_state` (`user_id` PK, `last_version`, `last_status`, `updated_at`), RLS enabled, `service_role`-only grants. Requires separate DB migration approval.
   - **Crash-safe acknowledgement, duplicate & out-of-order rules:**
     - Atomically upsert `event_id` with `eviction_status = 'PENDING'` and advance `last_version` inside one DB transaction **before** calling LiveKit/Auth.
     - Same `event_id` with `eviction_status = 'COMPLETED'` → return `{ accepted: true, duplicate: true, stale: false }` immediately.
     - Same `event_id` with `eviction_status = 'PENDING'` → **MUST resume eviction** (never short-circuit as duplicate!) and return `accepted: true` only once eviction completes and `eviction_status` transitions to `'COMPLETED'`.
     - `account_version < last_version` → if `eviction_status = 'COMPLETED'`, return `{ accepted: true, stale: true }`; never downgrade `last_status` or overwrite newer `last_version`. Still drain any older `'PENDING'` revocation row for safety.
     - `SUSPENDED` / `DELETED` at `>= last_version` → **revalidate** against `AuthService/CheckUserStatus` (fail closed with `UNAVAILABLE` if Auth is unreachable — keep `'PENDING'`, do **not** acknowledge!). Only skip eviction if a strictly higher version already recorded reactivation **and** `CheckUserStatus` confirms `active: true`; otherwise proceed with revocation & eviction.
   - **Immediate eviction & durable retry:** For every active `call_sessions` row where `user_id` is admitted (and any room where the user may hold an unexpired token, even if already absent!), mark `call_participants.revoked = true` and call `evict(room, user_id)` with `revokeTokenTs` (propose `now + 1s` cutoff within LiveKit's `±60s` window to eliminate the same-second `nbf === revokeTokenTs` gap). Mark `eviction_status = 'COMPLETED'` only after durable DB revocation **and** LiveKit eviction succeed across all target sessions. Return `UNAVAILABLE` / `INTERNAL` (sanitized `"Internal server error"`) on failure so Auth's outbox retries **and** Group's background `sweep()` independently drains remaining `'PENDING'` rows.
   - **Acknowledge only after `eviction_status = 'COMPLETED'`.**
   - **Error sanitization:** Never echo raw database, Auth, or LiveKit error details.

## 5. What This Proposal Does NOT Guarantee

- Zero-millisecond revocation across network partitions or Auth outbox dispatch lag (minimizes blind window from 30s sweep to push latency, not mathematical zero).
- Protection against **unknown/untracked rooms** or deployments running with `token_revocation.enabled: false` or without Redis persistence across restarts.
- Production readiness without separate approval of the proto expansion, DB migration, Auth outbox implementation, `sweep()` drain integration, and browser RTP replay testing.

## 6. Final Concise Auth Developer Integration Checklist (Hand-Off)

Existing 22-contract inventory remains unchanged until approved. On `origin/feature/auth-user` (`9fb8c07`):

1. **Prerequisites (before lifecycle push):** Mount external `auth.crt`/`auth-service.key` at `/app/certs/...` (or keep `AUTH_GRPC_ENABLED=false`), change `GROUP_SERVICE_CA_PATH` to `/app/certs/circleup-ca.pem` and `GROUP_SERVICE_HOST` to `group-service`, revert `0.0.0.0` REST binds in `docker-compose.yml`, fix `requestId.js` (`req.originalUrl` → `req.path`, validate `x-request-id`), allowlist `group-service` (`GROUP_TO_AUTH_GRPC_KEY`) on `CheckUserStatus`, and synchronize canonical `proto/auth.proto`.
2. **Lifecycle outbox (after proto/DB approval):** Emit `NotifyAccountLifecycle` atomically from an Auth transactional outbox with UUID v4 `event_id`, strictly monotonic per-user `account_version`, RFC 3339 UTC `occurred_at`, and `SUSPENDED`/`DELETED` status over TLS (`DNS:group-service`, `x-service-name: auth-user-service`, `x-service-key: <AUTH_TO_GROUP_GRPC_KEY>`, no user JWT, 5s deadline).
3. **Retry contract:** Retry `UNAVAILABLE` / `DEADLINE_EXCEEDED` / `RESOURCE_EXHAUSTED` / `INTERNAL` with exponential backoff until `{ accepted: true }` (`duplicate=true` / `stale=true` only after Group marks `eviction_status = 'COMPLETED'`).
