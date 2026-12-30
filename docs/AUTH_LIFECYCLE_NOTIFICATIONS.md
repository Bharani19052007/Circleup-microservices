# Proposed Auth-to-Group Account Lifecycle Notification Contract

Status: **Group `017` APPLIED (Phase 7.1); Auth `003` + Messaging `004` + Auth-to-Messaging gRPC IMPLEMENTED & TESTED LOCALLY (Phase 9.2 — NOT deployed / disabled by default)**
Last updated: 2026-12-29 (Phase 9.2 — per-destination durable outbox & Auth-to-Messaging lifecycle integration)
Owners: Auth (`develop` @ `15e8a75` + local changes) + Group + Messaging

> **Important:** Implementation, deployment, and live verification are tracked separately below. Live `auth-user-service` and `messaging-service` containers do **not** yet run `003`/`004` or `AUTH_TO_MESSAGING_GRPC_KEY`.

| Component | Implemented | Tested Locally | Deployed Live |
|---|---|---|---|
| Canonical `proto/group.proto` `NotifyAccountLifecycle` | Yes | Yes | Yes (Phase 7.1) |
| Group `017_proposed_account_lifecycle.sql` & `lifecycle.js` | Yes | Yes (PG18) | Yes (Phase 7.1) |
| Canonical `proto/messaging.proto` `NotifyAccountLifecycle` | Yes | Yes (TLS E2E) | No (pending Approval) |
| Auth `003_proposed_account_lifecycle_outbox.sql` (`account_lifecycle_deliveries`) | Yes | Yes (PG18 apply/rollback/ACL) | No (pending DB approval) |
| Auth `messaging.client.js` & per-destination `lifecycleOutbox.js` | Yes | Yes (`8/8` + full E2E) | No (default OFF) |
| Messaging `004_proposed_account_lifecycle.sql`, `createPgMessagingLifecycleStore`, `server.js` gRPC hook | Yes | Yes (`28/28` + full E2E) | No (default OFF) |
| Auth-to-Location optional outbox adapter (`location` default `enabled=false`) | Yes | Yes (skips `ACTIVE` restore) | No (pending `CU-09` approval) |

> **Asynchronous blind window:** Push delivery narrows revocation delay from 30s sweep/token expiry to outbox poll + gRPC latency, **not** mathematical zero. Group and Messaging continue checking `CheckUserStatus` fail-closed on token issuance, REST requests, and Socket.IO handshakes/refreshes.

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

## Phase 9.2.2 Live Acceptance Results (2026-12-29)

- **Gate C live suspend/restore (disposable non-admin `9db3ae99-0311-4411-892f-5f6185d1d0b5`, retained active for Gate D)**:
  - **Suspend (`d0a6073b-...`, `v1`)**: `PATCH /api/auth/account/:id/suspend` `200`, Auth→Location `stopUserLocationSharing` returned `success=true, stopped_count=0`, active Socket.IO disconnected (`io server disconnect`, `12.0s` client wall-clock). From `outbox.created_at`: Group `DELIVERED` `+5.17s` (eviction `+4.70s`), Messaging `DELIVERED` `+8.80s` (revocation `+8.34s`), parent `DELIVERED` `+8.80s`. Post-suspend: Auth `/me` `403`, login `403`, Messaging REST `401`, Socket.IO connect rejected.
  - **Restore (`adf273ed-...`, `v2`)**: Admin `PATCH /api/auth/account/:id/reactivate` `200` (admin profile untouched). From `outbox.created_at`: Group `DELIVERED` `+2.31s`, Messaging `DELIVERED` `+4.78s`, parent `DELIVERED` `+4.78s`. Post-restore: login `200`, Auth `/me` `200`, Messaging convs `200`, Socket.IO reconnect `true`.
  - **Duplicate/stale replay (`v1` `event_id` while at `v2`)**: Both `lifecycle.js:122` and `accountRevocation.js:313` return `{ accepted: true, duplicate: true, stale: false }` on matching `event_id`; DB state stayed `ACTIVE v2` (`updated_at` unchanged). Distinct-`event_id` stale rejection (`v1 < v2`) remains verified in disposable PG18 E2E (not executed on shared DB to avoid extra ledger rows).
  - **Pending**: Gate D approved deletion of `9db3ae99-...`, live active-call LiveKit participant disconnect + non-zero live-location session cleanup on disposable account, and optional durable Auth→Location outbox destination (`location=false`). Async pre-notification blind window remains documented.

### Gate D — Live Account Deletion & Active Location Cleanup (2026-12-29)

- **Target**: `9db3ae99-0311-4411-892f-5f6185d1d0b5` (`cu-p922-disp-1c4f5898@example.invalid`), temporarily joined to `b2bca04b-142d-4e59-a807-1a51cd5ba88b` (`EMAIL` invite `a195722b-0ef5-43a3-9d0f-ed3d8311c371`, `membership_id=b575c408-150f-41af-94bf-c6d8810006aa`, `role=MEMBER`) with 1 active synthetic live-location session (`0.0101, -0.0202`, `membership_id` matched).
- **Result (`PASS`)**: `DELETE /api/auth/account/9db3ae99-0311-4411-892f-5f6185d1d0b5` returned `200` (`deleted=true`, `profileDeleted=true`, **`locationCleanup: { success: true, stopped_count: 1 }`**). Verified `0` active/total location rows for the deleted user (`liveOthers=4` unchanged).
- **Lifecycle delivery (`0e6717e2-af56-4f07-8875-d9ba2cb67931`, `v3 DELETED`)**: Group `DELIVERED` `+4.04s` (completed `+4.36s`), Messaging `DELIVERED` `+6.06s` (completed `+5.71s`), parent `DELIVERED` `+6.06s`. Active Socket.IO disconnected (`io server disconnect`, `9.04s` wall-clock); post-delete Auth admin lookup `404`, `/me` `401`, Messaging REST/send `401`, Socket.IO reconnect rejected. All 3 stores at `version=3, last_status=DELETED` (`0` duplicates, `0` non-delivered).
- **Temporary membership cleanup (`PASS`, 2026-12-29)**: Owner A `DELETE /api/groups/b2bca04b-142d-4e59-a807-1a51cd5ba88b/members/9db3ae99-0311-4411-892f-5f6185d1d0b5` returned `200`; `queue_location_member` enqueued job **`9099567c-0dc9-49f9-bd94-d0b9df69b953`** (`operation=StopMemberLocation`, `group_id=b2bca04b-...`, `user_id=9db3ae99-...`, `membership_id=b575c408-150f-41af-94bf-c6d8810006aa`), completed by unchanged `location-cleanup-worker` (`outcome=done`, `attempts=1`, `last_error=null`, `15:57:20.594Z -> 15:57:24.564Z`, `+3.97s` DB / `10.81s` wall-clock). Outbox `done: 3 -> 4` (`open=0`, prior `3` jobs untouched), `dispLiveAfter=0`, fixture group restored to `2` members (`OWNER` + `MEMBER`), accepted historical invite `a195722b-0ef5-43a3-9d0f-ed3d8311c371` retained for audit.

### Phase 9.4.1 — Migration `018` Deployed & Live Automatic Cleanup Verified (2026-12-30)

**Status: DEPLOYED & LIVE-VERIFIED** on shared Supabase + `circleup-group-service:phase941-cleanup` (rollback tag `circleup-rollback/group-service:phase71-calling-51bb29643f7d`, `51bb29643f7d`). All 9 unrelated containers unchanged (`OTHER_9_IDENTICAL=True`).

- **Migration `018` applied atomically** (`lock_timeout='5s'`, `017` definition & grants backed up privately in `phase941_017_backup.json`): `membership_cleanup_status` column (`3` pre-existing rows defaulted to `NOT_REQUIRED`), `account_lifecycle_membership_jobs` (`RLS=t`, `4` indexes, `service_role` `SELECT/INSERT/UPDATE` only — no `DELETE`), `process_deleted_user_memberships`, `guard_deleted_account_membership` trigger. Pre-existing historical `orphan_owner_memberships=1` left untouched.
- **Live acceptance** (single approved disposable non-admin `b30cfda4-0817-4f90-8702-d7a80fa659d4` / `cu-p941-disp-d602d3f9@example.invalid`, `MEMBER` `5539cb9d-bf93-48c0-bfc1-f645adf556ea` in `b2bca04b-142d-4e59-a807-1a51cd5ba88b`):
  - `SUSPEND v1` (`56105e1e-...`): Group & Messaging `DELIVERED` (attempt 1); membership retained (`1`), `cleanupJobs=0`, `NOT_REQUIRED`.
  - `RESTORE v2` (`fd37895a-...`): Group & Messaging `DELIVERED` (attempt 1); membership retained (`1`), `cleanupJobs=0`, both `ACTIVE v2`.
  - Live duplicate `v1` replay over TLS gRPC: `{ accepted: true, duplicate: true, stale: false }`.
  - Live distinct stale `v1 DELETED` over TLS gRPC: `{ accepted: true, duplicate: false, stale: true }`, membership retained (`1`), `cleanupJobs=0`, `NOT_REQUIRED`, state remained `ACTIVE v2`.
  - `DELETE v3` (`67d9b02a-...`): Auth `DELETE` `200`, `locationCleanup: { success: true, stopped_count: 1 }`, Group & Messaging `DELIVERED` (`DELETED:v3`), **NO manual owner DELETE**:
    - Auto cleanup job `e22c550a-3ebf-42dd-bf57-79c29564234d`: `REMOVED`, `attempts=1`, linked `location_outbox_id=d4b7020d-25d4-405e-a08a-750b8ebec2dc`, event `membership_cleanup_status='COMPLETED'`.
    - Auto `location_cleanup_outbox` job `d4b7020d-25d4-405e-a08a-750b8ebec2dc`: `StopMemberLocation`, exact `membership_id=5539cb9d-...`, `outcome='done'`, `attempts=1`.
    - Duplicate `v3` replay: `{ accepted: true, duplicate: true, stale: false }` (`v3_jobs_count=1`). Direct resurrection blocked (`CU403 ACCOUNT_DELETED`).
    - Invariants: `fixture_members=2`, `orig_pair_intact=2`, `disp_members_left=0`, `orphan_owners=1`, `disp_live_left=0`, `live_all=5`, `outbox_done=4→5`, `outbox_open=0`, `hist_invite_status='ACCEPTED'`, `open_calls=0`, `convs=4`, `msgs=9`, `profiles=21`.
- **Note on deleted `OWNER` policy**: Deleted `OWNER` rows remain quarantined (`OWNER_PROTECTED` / `REVIEW_REQUIRED`) pending a separate ownership-transfer/group-deletion policy. Historical `orphan_owner_memberships=1` was **not** modified.
- **Note on Group→Media cold timeout**: First two cold `GET /storage` calls hit Group's `5s` gRPC deadline while Media's Supabase query took `13.8s` (`grpcStatus: 0`); subsequent retry returned `200` (`379 / 104857600 / 104857221`).
