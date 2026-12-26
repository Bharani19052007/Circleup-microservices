# Architecture & Integration Decisions (ADRs)

## ADR-001: Establish Persistent `AGENTS.md` and `docs/` Files
- **Date**: 2026-12-24
- **Context**: No `AGENTS.md` existed in `CircleUp-Group-gRPC`, git history, or `CircleUp-Team`.
- **Decision**: Create root `AGENTS.md`, `services/group-service/AGENTS.md`, and structured `docs/` files (`PROJECT_STATUS.md`, `REQUIREMENTS.md`, `TASKS.md`, `INTEGRATION.md`, `DECISIONS.md`) as the single source of truth for rules, boundaries, and verified status.

## ADR-002: Keep `DeleteGroupMedia` Disconnected on the Group Side
- **Date**: 2026-12-24
- **Context**: Immediate synchronous deletion of group media across services risks partial failure or irreversible data loss on shared storage.
- **Decision**: Expose `deleteGroupMedia` only in opt-in `media.client.js`; do not wire it into Group REST routes or deletion flows until an outbox/idempotent workflow (modeled after migration 014) is agreed and verified against disposable data.

## ADR-003: Keep `AUTH_GRPC_ENABLED=false` Until Reconciled with `origin/feature/auth-user` (`33f08b5`)
- **Date**: 2026-12-24
- **Context**: `origin/feature/auth-user` (`33f08b5`) already implemented Auth TLS + account suspension/deletion + Location client, while `CircleUp-Group-gRPC` added stricter gRPC auth/allowlist/UUID/error-sanitization/fail-closed startup changes on top of `b7fe882`.
- **Decision**: Preserve both without overwriting or merging here; publish a compatibility report in `docs/INTEGRATION.md` and keep `AUTH_GRPC_ENABLED=false` in `docker-compose.yml` until the Auth owner reconciles both sets and verifies live Group↔Auth Docker TLS.

## ADR-004: Build Media Security Updates Under Separate Tag `circleup-media-service:grpc-tls-v3`
- **Date**: 2026-12-24
- **Context**: `circleup-media-service:grpc-tls-v2` predated the RPC allowlist, error sanitization, and `NOT_FOUND` mapping changes, and `circleup-team-media-service-1` is a shared running container.
- **Decision**: Tag the updated image separately as `circleup-media-service:grpc-tls-v3` and run live integration checks only on a temporary isolated Docker network (`circleup-media-verify-net`) that is removed afterward.

## ADR-005: Strict UUID Contract Enforcement Across Group and Media
- **Date**: 2026-12-24
- **Context**: Live probing revealed 10 legacy rows in Media's Supabase `media` table use non-UUID string IDs (lengths 6/8 and 5/7), and `group_profile_media` has 0 rows.
- **Decision**: Do **not** weaken UUID validation in `peer.client.js` or `media-service/src/grpc/grpc.auth.js` to accommodate legacy test strings, and do **not** modify shared Supabase rows without approval. Record populated-UUID live verification as blocked until a disposable/approved UUID fixture is supplied.

## ADR-006: Directional Service-Key Separation Without Uncoordinated Rotation
- **Date**: 2026-12-24
- **Context**: Hash-based audit confirmed all 6 directional keys in `group-service/.env` are unique and match their peer counterparts in Media and Location. Group-side validation gaps were closed via shared `services/group-service/src/grpc/grpc.keys.js` (covering `grpc.auth.js`, `peer.client.js`, `location.client.js`, and `locationCleanup.js`). Location (`location.server.js`) and Auth (`33f08b5`) gaps remain tracked for their owners.
- **Decision**: Do not rotate any existing shared keys until all developers coordinate.

## ADR-009: User Checkpoint Decisions (2026-12-24)
- **Decisions confirmed**:
  1. Do not create/modify shared Supabase test records; use [docs/MEDIA_FIXTURE_PLAN.md](MEDIA_FIXTURE_PLAN.md) for approval.
  2. Do not weaken UUID validation or migrate legacy Media rows.
  3. Auth reconciliation belongs to the Auth developer ([docs/AUTH_PROPOSED_CHANGES.md](AUTH_PROPOSED_CHANGES.md)).
  4. Keep running common Docker Media container untouched.
  5. Do not change shared REST auth architecture without coordination.
  6. Retain existing localhost REST bindings and Tailscale configuration.
  7. Do not rotate service keys without cross-team coordination.

## ADR-010: Group Description Maximum Length (500 Characters)
- **Date**: 2026-12-24
- **Context**: Migration `001_create_group_tables.sql` defines `name VARCHAR(100) NOT NULL` and `description TEXT` with no length constraint; no repository or frontend doc specifies a description limit.
- **Decision**: Apply a consistent `500`-character trimmed limit (`MAX_DESCRIPTION_LENGTH = 500`) in the Group service layer for both `createGroup` and `updateGroup` (preserving empty/whitespace → `null`). This bounds payload/storage growth without requiring a locking DB migration; it can be adjusted later if product requirements specify a different limit.

## ADR-011: Route Unsupported Location Cleanup Operations to `review` (Migration 015 Proposal)
- **Date**: 2026-12-24
- **Context**: Migration `014`'s `location_cleanup_outbox` already supports `outcome = 'review'`, but `finish_location_cleanup(uuid, uuid, boolean)` only sets `'done'` or retries until `'failed'`. An unsupported `operation` would otherwise retry 8 times.
- **Decision**: Add an additive, non-applied migration `015_location_cleanup_review.sql` introducing `group_service.review_location_cleanup(uuid, uuid, text)` (and guarding `claim_location_cleanup()`). Update `locationCleanup.js` to route unknown operations to `review_location_cleanup` with safe fallback to `finish_location_cleanup(..., p_ok: false)` when `015` is not yet installed (never calling Location gRPC for unknown operations). Do not modify already-applied migration `014` or live outbox rows.

## ADR-012: Standardize Inbound Auth Key on `AUTH_TO_GROUP_GRPC_KEY` with Deprecated Alias
- **Date**: 2026-12-24
- **Context**: The Auth developer requires `AUTH_TO_GROUP_GRPC_KEY` for Auth → Group gRPC authentication; existing Group local `.env` and prior commit `55bafa5` used `AUTH_SERVICE_GRPC_KEY`.
- **Decision**: Standardize on `AUTH_TO_GROUP_GRPC_KEY` in `grpc.keys.js`, `grpc.auth.js`, `.env.example`, and tests, while retaining `AUTH_SERVICE_GRPC_KEY` as a deprecated alias representing the same logical credential. Reject conflicting values when both are set, emit a safe deprecation warning when only the alias is set, and enforce uniqueness against all other directional credentials (including `GROUP_TO_AUTH_GRPC_KEY`). No runtime keys rotated.

## ADR-013: Treat Legacy `AUTH_SERVICE_GRPC_KEY` as Compromised for New Isolated Auth Integration
- **Date**: 2026-12-24
- **Context**: The previously exposed legacy `AUTH_SERVICE_GRPC_KEY` cannot be trusted for new Auth → Group integration testing. PR #18 (`66fc9e7`–`9608da2`) was merged into `origin/develop` at `0bd7153`.
- **Decision**: Do not reuse the legacy `AUTH_SERVICE_GRPC_KEY` for new isolated Auth integration tests and do not generate a competing local key. Wait for the Auth developer's freshly coordinated `AUTH_TO_GROUP_GRPC_KEY` via secure local file exchange, omit the deprecated alias in isolated test env files, and leave common runtime credentials untouched until coordinated cutover.

## ADR-007: Do Not Silently Modify Other Developers' Business Logic
- **Date**: 2026-12-24
- **Context**: `getGroupMediaCount` in `services/media-service/src/services/mediaService.js` swallows Supabase errors and returns `0`.
- **Decision**: Document the bug and propose a minimal patch for the Media owner in `docs/INTEGRATION.md` rather than editing Media business logic silently.

## ADR-008: Distinguish Automated Loopback Tests from Live Integration Evidence
- **Date**: 2026-12-24
- **Decision**: Always report verification layers separately: (1) automated loopback TLS/mocked tests (51/51), (2) isolated live Docker empty-UUID tests (22/22), and (3) unverified populated-UUID reads, live mutations, and cross-service cutover.

## ADR-014 Approved Group calling policy

Group owns call lifecycle and authorization. OWNER and MEMBER may start, inspect, join, reconnect and leave one open call per group. Only the current OWNER may end it for everyone. Creation gives no termination privilege. Automatic cleanup retains its separate system path. Voice requires VOICE_CALLS, video requires both VOICE_CALLS and VIDEO_CALLS. Explicit true is required. An authenticated active member may leave and an owner may end even after feature loss. No ADMIN, call history listing, storage transfer or new Group RPC. Reuse Group membership and feature storage locally. The Auth Phase 2 status method is the only additional outgoing dependency. Fail closed while it is Media-only. Use a Group-local wire projection until coordinated proto alignment. See [integration guide](LIVEKIT_INTEGRATION.md).

A failed participant check must not prevent later removals in that room. Keep sequential checks to bound Auth concurrency and retry incomplete reconciliation via webhook redelivery or the next sweep.

## ADR-015 Two-stage LiveKit admission

Preserve ADR-014 roles and flags. Issue a signaling-only grant for 60 seconds by default, configurable up to 300 seconds. Bind it to the membership generation and recheck authority before enabling media. Disable automatic room creation in the dedicated lab. The benefit is reduced original-grant exposure. The cost is webhook-dependent activation latency and an extra RoomService call. SDK-refreshed grants can still carry media authority. Production calling remains disabled pending an approved revocation design and signaling controls.

## ADR-016 Self-hosted LiveKit token_revocation and residual blind-window gate

- **Date**: 2026-12-26 (Phase 4)
- **Context**: Empirical testing on isolated `livekit/livekit-server:v1.14.1` confirmed `token_revocation` (`enabled: true`) is implemented in self-hosted `config.Config`, and `RemoveParticipant` with `revokeTokenTs` returns `401 invalid token: revoked` for connected participants' original and media-enabled tokens. However, `v1.14.1` silently returns `200` without storing revocation for already-absent participants, rejects `nbf === revokeTokenTs` for ~1s on immediate rejoin, and cannot close the pre-notification blind window before Group learns of a suspension/deletion.
- **Decision**: Pass `revokeTokenTs` (Unix epoch seconds `bigint`) in `evict()` unconditionally (safely ignored when server revocation is off) and enable `token_revocation` in `demo/livekit.yaml`. Keep production `LIVEKIT_ENABLED=false` until an Auth push notification contract (or managed LiveKit Cloud / approved admission-fenced proxy decision), distributed HA revocation verification, and signaling log redaction are completed.
