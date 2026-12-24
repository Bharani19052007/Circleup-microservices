# Group Service Final Readiness Report

Last updated: 2026-12-24
Worktree / Branch: `CircleUp-Group-gRPC` (`feature/group-grpc-integration`, base `b7fe882`)
Docker image (isolated, not deployed): `circleup-group-service:grpc-hardened-v1` (`75e19286ab2b`)

> **Important**: Automated loopback TLS/HTTP tests (**64/64**) and isolated container checks are clearly separated below from live cross-service/Supabase integration tests. No commits, pushes, merges, deployments, key rotations, or shared DB modifications have been performed.

---

## 1. Complete REST Endpoint Inventory (20 Endpoints)

| # | Method | Path | Auth | Handler | Key Behavior / Validation |
|---|---|---|---|---|---|
| 1 | `GET` | `/` | Public | `app.js` | Service banner JSON (`200`) |
| 2 | `GET` | `/health` | Public | `health.routes.js` | `{ success, service, status: "UP", timestamp }` (`200`) |
| 3 | `POST` | `/api/groups` | JWT | `group.controller.createGroup` | `name` (1–100 trimmed), `description` (optional, ≤500 trimmed, empty→`null`), `owner_id` from `req.user.id` |
| 4 | `GET` | `/api/groups` | JWT | `group.controller.getMyGroups` | Lists groups for `req.user.id` |
| 5 | `GET` | `/api/groups/:groupId` | JWT | `group.controller.getGroupById` | Member-only (`404` otherwise); UUID check |
| 6 | `PATCH` | `/api/groups/:groupId` | JWT | `group.controller.updateGroup` | Owner-only (`404` otherwise); allows only `name` (≤100) and `description` (≤500/null) |
| 7 | `DELETE` | `/api/groups/:groupId` | JWT | `group.controller.deleteGroup` | Owner-only (`404` otherwise); cascades `group_members`, triggers Location outbox (Media `DeleteGroupMedia` NOT wired) |
| 8 | `GET` | `/api/groups/:groupId/members` | JWT | `group.controller.getGroupMembers` | Member-only; returns membership rows (no Auth profile enrichment yet) |
| 9 | `DELETE` | `/api/groups/:groupId/members/:userId` | JWT | `group.controller.removeGroupMember` | Owner-only (`403`); owner cannot remove self (`409`); triggers Location outbox |
| 10 | `DELETE` | `/api/groups/:groupId/leave` | JWT | `group.controller.leaveGroup` | Member-only; owner must transfer ownership first (`409`); triggers Location outbox |
| 11 | `PATCH` | `/api/groups/:groupId/transfer-ownership` | JWT | `groupSettings.controller.transferOwnership` | Owner-only (`403`); target must be existing member (`409`) |
| 12 | `GET` | `/api/groups/:groupId/storage` | JWT | `groupSettings.controller.getStorage` | Member or `storage_admins` (`404` otherwise); migration `012` |
| 13 | `PATCH` | `/api/groups/:groupId/storage` | JWT | `groupSettings.controller.setLimit` | `storage_admins` only (`403`); `limit_bytes` non-negative safe integer |
| 14 | `POST` | `/api/groups/:groupId/invitations` | JWT | `invitation.controller.createInvitation` | Owner-only; `EMAIL`/`PHONE`/`LINK`; blocks self-invite; single-use SHA-256 hashed link token; resilient `23505` duplicate check (`409`) |
| 15 | `GET` | `/api/groups/:groupId/invitations` | JWT | `invitation.controller.getGroupInvitations` | Owner-only; marks overdue `PENDING` as `EXPIRED` in response |
| 16 | `GET` | `/api/invitations` | JWT | `invitation.controller.getMyInvitations` | Verified email/phone matches only; returns `[]` if neither verified |
| 17 | `POST` | `/api/invitations/join` | JWT | `invitation.controller.joinGroupByLink` | 64-hex token hashed with SHA-256; atomic single-use RPC |
| 18 | `POST` | `/api/invitations/:invitationId/accept` | JWT | `invitation.controller.acceptInvitation` | Requires verified email/phone matching recipient |
| 19 | `POST` | `/api/invitations/:invitationId/decline` | JWT | `invitation.controller.declineInvitation` | Requires verified email/phone matching recipient |
| 20 | `PATCH` | `/api/invitations/:invitationId/revoke` | JWT | `invitation.controller.revokeInvitation` | Owner-only |

Global middleware: `helmet()`, `cors({ origin: FRONTEND_ORIGIN || "http://localhost:5173" })`, `express.json()`, JSON `404` handler, centralized `error.middleware.js` (`400` malformed JSON, `413` too large, `415` unsupported encoding, sanitized `500`).

---

## 2. gRPC Method Inventory

### Incoming (`circleup.group.v1.GroupService` on `:50052`, TLS)

| RPC | Allowed Callers | User JWT Required | Backing Logic |
|---|---|---|---|
| `CheckGroupExists` | `media-service`, `auth-user-service` | No (service-only) | `groups` lookup |
| `CheckMembership` | `media-service`, `location-service`, `auth-user-service` | Yes (`user_id` == JWT) | `group_members` lookup |
| `CheckGroupPermission` | `media-service`, `auth-user-service` | Yes (`user_id` == JWT) | Role policy (`OWNER`/`MEMBER`) |
| `GetStorageLimit` | `media-service`, `auth-user-service` | Yes (`user_id` == JWT) | Migration `012` `get_group_storage` (returns `NOT_FOUND` on absent access) |
| `CheckFeatureEnabled` | `media-service`, `auth-user-service` | Yes (`user_id` == JWT) | Migration `013` `get_group_rules` (case-insensitive input, missing→`false`) |
| `GetGroupRules` | `media-service`, `auth-user-service` | Yes (`user_id` == JWT) | Migration `013` `get_group_rules` (`PERMISSION_DENIED` on absent membership, `0` preserved, unset omitted) |

### Outgoing Clients

| Peer | Client Module | RPCs | Status |
|---|---|---|---|
| Location (`:50053`) | `src/grpc/location.client.js` | `GetGroupLiveLocations`, `GetGroupPins`, `DeleteGroupLocationData`, `StopMemberLocation` | **Active** (`locationCleanup.js` uses `DeleteGroupLocationData` & `StopMemberLocation`); hardened with `grpc.keys.js` & JWT whitespace/comma check |
| Auth (`:50051`) | `src/grpc/auth.client.js` (`peer.client.js`) | `GetUserProfile`, `GetUsersByIds` | **Opt-in only**; loopback-tested; blocked on `33f08b5` reconciliation |
| Media (`:50054`) | `src/grpc/media.client.js` (`peer.client.js`) | `GetGroupStorageUsage`, `GetGroupMediaCount`, `GetGroupMediaSummary`, `GetMemberStorageUsage`, `GetGroupMedia`, `GetGroupProfileMedia`, `UpdateGroupProfileMedia`, `DeleteGroupProfileMedia`, `DeleteGroupMedia` | **Opt-in only**; 6 read-only RPCs live-tested against empty UUID; **`DeleteGroupMedia` intentionally disconnected** |

---

## 3. Database Tables & Migrations (`group_service` schema)

| Migration | Tables / Objects | Notes |
|---|---|---|
| `001_create_group_tables.sql` | `groups`, `group_members`, `group_invitations` + indexes + RLS | `groups.name VARCHAR(100)`, `groups.description TEXT` (app-level ≤500 per ADR-010); `ON DELETE CASCADE` on FKs |
| `002_create_group_function.sql` | `create_group(p_name, p_description, p_owner_id)` | Atomic group + `OWNER` membership creation |
| `003_configure_group_permissions.sql` | Schema/table/function grants | Revokes `PUBLIC, anon, authenticated`; grants `service_role` |
| `004_accept_invitation_function.sql` | `accept_invitation` | Row-locked, verified contact match, expiry & duplicate guard |
| `005_decline_invitation_function.sql` | `decline_invitation` | Row-locked, verified contact match |
| `006_prevent_duplicate_invitations.sql` | `uq_pending_group_recipient`, `expire_previous_invitation()` | Minor gap: trigger function omits explicit `REVOKE` |
| `007_revoke_invitation_function.sql` | `revoke_invitation` | Owner-only, row-locked |
| `008_join_group_by_link.sql` | `join_group_by_link` | SHA-256 token hash, single-use, concurrent-safe |
| `009_remove_group_member.sql` | `remove_group_member` | Owner-only, protects `OWNER` row |
| `010_leave_group.sql` | `leave_group` | Blocks owner leave without ownership transfer |
| `011_transfer_group_ownership.sql` | `transfer_group_ownership` | Atomic demote-then-promote respecting `idx_one_owner_per_group` |
| `012_group_storage.sql` | `storage_admins`, `storage_limits`, `get_group_storage`, `set_group_storage_limit` | JSON numbers; optional `media_usage_by_group` hook; `0` allowed |
| `013_group_features_and_rules.sql` | `group_features`, `group_rules`, `get_group_rules` | `::TEXT` byte limits; `max_image_bytes >= 1`; `^[A-Z][A-Z0-9_]{0,63}$` |
| `014_location_cleanup_outbox.sql` | `location_cleanup_outbox`, triggers, `claim_location_cleanup`, `finish_location_cleanup` | At-least-once outbox; 60s lease; 8 retries with backoff |
| `015_location_cleanup_review.sql` | `review_location_cleanup`, hardened `claim_location_cleanup` | **Proposed additive migration (NOT applied to any DB)**; routes unsupported operations directly to `'review'` |

---

## 4. Security Architecture Summary

- **Transport**: One-way TLS on all gRPC links using shared Root CA (`circleup-ca.pem`) and DNS SAN hostname verification. No `NODE_TLS_REJECT_UNAUTHORIZED=0`, no gRPC on Tailscale Serve.
- **Directional key isolation**: `src/grpc/grpc.keys.js` enforces 64-hex format and constant-time (`timingSafeEqual`) uniqueness across all 6 keys in `grpc.auth.js`, `peer.client.js`, `location.client.js`, and `locationCleanup.js`. Hash audit confirmed all 6 keys in `services/group-service/.env` are unique. No keys rotated.
- **Identity & JWT**: REST routes require verified Supabase JWTs (`req.user.id`); gRPC user-scoped RPCs require `authorization: Bearer <token>` matching `request.user_id` (`CheckGroupExists` is service-only). `location-service` is restricted strictly to `CheckMembership`.
- **Error hygiene**: Centralized `error.middleware.js` prevents Express HTML/stack leaks on malformed JSON and unexpected errors; `group.controller.js`, `invitation.controller.js`, and `groupSettings.controller.js` log only `{ name, code }` on `500`s and return `"Internal server error"`. gRPC returns generic `"Internal server error"`.
- **Container hygiene**: `circleup-group-service:grpc-hardened-v1` runs as non-root `node`, supports `--read-only --cap-drop ALL --security-opt no-new-privileges:true`, copies `proto/`, and excludes `.env*`, `certs/`, `*.key`, `*.pem`, `*.crt`, `node_modules`, and `.git`.

---

## 5. Verification Results

### Automated Loopback TLS / HTTP Tests — **47/47 Group-only, 69/69 Full**
```powershell
$env:OPENSSL_EXE='C:\Program Files\Git\usr\bin\openssl.exe'
# Group-only (verified standalone on origin/develop b7fe882): 47/47
node --test services/group-service/tests/grpc-contract.test.mjs services/group-service/tests/grpc-keys.test.mjs services/group-service/tests/rest-auth.test.mjs services/group-service/tests/group-hardening.test.mjs
# Full cross-service suite: 69/69
node --test services/group-service/tests/grpc-contract.test.mjs services/group-service/tests/grpc-keys.test.mjs services/group-service/tests/rest-auth.test.mjs services/group-service/tests/group-hardening.test.mjs services/group-service/tests/media-client-integration.test.mjs services/media-service/tests/grpc-auth.test.mjs services/auth-user-service/tests/grpc-auth.test.mjs
```
- `group-service/tests/grpc-contract.test.mjs`: **34/34** (Group-independent)
- `group-service/tests/grpc-keys.test.mjs`: **4/4**
- `group-service/tests/rest-auth.test.mjs`: **5/5** (all 18 protected endpoints)
- `group-service/tests/group-hardening.test.mjs`: **4/4**
- `group-service/tests/media-client-integration.test.mjs`: **5/5** (excluded from Group-only commits; preserved for Media PR)
- `media-service/tests/grpc-auth.test.mjs`: **8/8**
- `auth-user-service/tests/grpc-auth.test.mjs`: **9/9**

### Isolated Docker Checks
- **Group `circleup-group-service:grpc-hardened-v1` (`75e19286ab2b`)**: Built cleanly; non-root `node`; zero excluded secret/cert/env files inside `/app`; all 4 canonical protos and hardening markers present; isolated container with `--read-only --cap-drop ALL --security-opt no-new-privileges:true` passed `GET /health` (`200 UP`), malformed JSON (`400 application/json "Invalid JSON payload"`), unauthenticated `GET /api/groups` (`401`), and gRPC TLS port `50052` listening. Temporary container and certs removed.
- **Group → Media live isolated Docker (`circleup-media-service:grpc-tls-v3`)**: **22/22 passing** (empty-UUID live Supabase reads + TLS hostname mismatch/untrusted CA/auth/duplicate-metadata/UUID/unknown-RPC checks). Populated UUID rows and mutation RPCs remain **unverified live**.

---

## 6. Requirements Status & Team Dependencies

**Completed (Group-owned)**:
- Centralized `error.middleware.js`, 500-char description validation (ADR-010), `locationCleanup.js` unsupported-op `review` routing + proposed migration `015` (ADR-011), sanitized controller logging, resilient `uq_pending_group_recipient` matching, `proto/location.proto` comment encoding fix, shared `grpc.keys.js` validation across all 6 keys, `location.client.js` key/JWT hardening, full regression suite (`64/64`), isolated `grpc-hardened-v1` image check.

**Pending / Team Dependencies**:
- **Approval-gated**: Disposable Media DB/storage fixture (`docs/MEDIA_FIXTURE_PLAN.md`), applying migration `015`, replacing running common containers (`circleup-team-group-service-1`, `circleup-team-media-service-1`), durable `media_cleanup_outbox` workflow before connecting `DeleteGroupMedia`.
- **Auth owner**: Reconcile `origin/feature/auth-user` (`33f08b5`) per `docs/AUTH_PROPOSED_CHANGES.md`; keep `AUTH_GRPC_ENABLED=false` until verified; resolve `100.89.84.72:5001` vs `127.0.0.1:5001` and `auth-service.key` vs `auth.key`.
- **Media owner**: Fix `getGroupMediaCount` silent error swallowing (`docs/INTEGRATION.md`), coordinate REST JWT architecture, consider `USER node` + excluding `tests/` from image, provide disposable UUID-based test fixture.
- **Location owner**: Add 64-hex/case-insensitive key checks + reuse checks across `AUTH_SERVICE_SECRET`/`GROUP_TO_LOCATION_GRPC_KEY`/`LOCATION_SERVICE_GRPC_KEY`, fix `||` startup key check, align on membership-generation check before production cleanup.
- **Deferred product items**: Group feature/rules REST admin endpoints, Auth profile enrichment on `getGroupMembers`, description DB-level check constraint (if desired after confirming 500-char limit with product).

---

## 7. Deployment Readiness

- **Group Service (`circleup-group-service:grpc-hardened-v1`)**: **Ready for staging/isolated cutover** once approval is given (optional migration `015` can be applied independently before/after upgrading the worker, since the worker safely falls back if `015` is absent).
- **Group ↔ Media live populated/mutation**: **Not ready** (blocked on disposable UUID fixture).
- **Group ↔ Auth live**: **Not ready** (blocked on `33f08b5` reconciliation & cert/key alignment).
- **Group `DeleteGroupMedia`**: **Not enabled** (intentionally disconnected pending durable cleanup workflow).

---

## 8. Proposed Group-Owned Commit Plan & PR Description (Not Executed)

### Proposed Commits (Group-Owned Scope Only)
1. `chore(proto): align canonical auth, media, and location protos` (`proto/auth.proto`, `proto/media.proto`, `proto/location.proto`)
2. `feat(group-grpc): implement migration 013 rules RPCs and inbound auth role` (`services/group-service/src/grpc/group.grpc.repository.js`, `group.grpc.service.js`, `grpc.auth.js`, `.env.example`)
3. `feat(group-grpc): add opt-in Auth/Media clients and shared directional key validation` (`grpc.keys.js`, `peer.client.js`, `auth.client.js`, `media.client.js`, `location.client.js`)
4. `fix(group-rest): add centralized error middleware, description limit, and error sanitization` (`app.js`, `error.middleware.js`, `group.service.js`, `invitation.service.js`, `group.controller.js`, `invitation.controller.js`, `groupSettings.controller.js`)
5. `fix(group-worker): route unsupported cleanup operations to review state` (`workers/locationCleanup.js`, `migrations/015_location_cleanup_review.sql`)
6. `test(group): add Group-independent gRPC, key validation, REST auth, and hardening tests` (`services/group-service/tests/grpc-contract.test.mjs`, `grpc-keys.test.mjs`, `rest-auth.test.mjs`, `group-hardening.test.mjs`)
7. `docs: add AGENTS.md, architecture docs, status reports, and cross-service proposals` (`AGENTS.md`, `services/group-service/AGENTS.md`, `GROUP-GRPC.md`, `docs/*.md`)

*(Keep `services/media-service/*`, `services/auth-user-service/*`, and `services/group-service/tests/media-client-integration.test.mjs` out of the Group PR so each owner reviews/merges their own branch separately.)*

### Proposed PR Description
- **Summary**: Completes Group Service gRPC integration hardening (migration 013 rules RPCs, optional Auth caller role, opt-in Auth/Media TLS clients, shared directional key validation across all 6 keys), REST hardening (centralized JSON error middleware, 500-char description limit, sanitized controller logging, resilient duplicate-invitation `23505` handling), cleanup worker `review` routing (additive migration `015` proposed, not applied), and persistent project docs.
- **Safety**: `DeleteGroupMedia` remains disconnected; `AUTH_GRPC_ENABLED` remains `false`; no shared DB, keys, or running common containers altered.
- **Verification**: 64/64 automated loopback TLS/HTTP tests passing; `circleup-group-service:grpc-hardened-v1` builds cleanly as non-root `node` with zero secrets inside and passes isolated `/health`, malformed-JSON `400`, unauth `401`, and TLS port `50052` probes; 22/22 isolated live Docker Group→Media checks passed against empty-UUID fixture.

---

## 9. Remaining Risks & Blockers

1. **Legacy non-UUID Media test rows** (10 rows, 0 UUIDs; 0 `group_profile_media` rows) block populated-UUID live read/signed-URL verification.
2. **Unverified live Media mutation RPCs** until a disposable Supabase DB & storage fixture is approved.
3. **Auth `33f08b5` divergence** risks overwrite/merge conflicts if branches are merged carelessly.
4. **Location cleanup rejoin race** during active RPC still needs membership-generation tracking before production.
5. **Migration `006` minor gap**: `expire_previous_invitation()` lacks explicit `REVOKE` (not directly RPC-callable as a trigger, low risk).
6. **Migration `012` vs `013` status-code asymmetry**: `GetStorageLimit` returns `NOT_FOUND` on denied access; `GetGroupRules` returns `PERMISSION_DENIED`.
