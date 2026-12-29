# Focused Git Diff Summary (`feature/group-grpc-integration` vs `b7fe882`)

Last updated: 2026-12-24
No commits, pushes, merges, or deployments have been made.

---

## A. Group-Owned Changes (`services/group-service/` & Canonical Protos / Docs)

### Modified Files
- `services/group-service/.env.example` — Added placeholders for `GROUP_TO_AUTH_GRPC_KEY`, `GROUP_TO_MEDIA_GRPC_KEY`, `MEDIA_SERVICE_GRPC_KEY`, `LOCATION_SERVICE_GRPC_KEY`, `AUTH_SERVICE_GRPC_KEY`, and optional host/port/CA overrides (no secrets).
- `services/group-service/src/grpc/group.grpc.repository.js` — Added `getGroupRules(groupId, userId)` calling migration 013 RPC `get_group_rules`.
- `services/group-service/src/grpc/group.grpc.service.js` — Implemented `checkFeatureEnabled` and `getGroupRules` using migration 013 (preserves absent limits and `"0"` quota; validates feature keys and bigint strings).
- `services/group-service/src/grpc/grpc.auth.js` — Added optional `AUTH_SERVICE_GRPC_KEY` inbound Auth role (6-RPC allowlist + JWT requirement); refactored `MEDIA_SERVICE_GRPC_KEY`, `LOCATION_SERVICE_GRPC_KEY`, and `AUTH_SERVICE_GRPC_KEY` validation onto shared `grpc.keys.js` so **all 3 inbound keys** reject reuse against all 5 other directional keys.
- `services/group-service/src/grpc/location.client.js` — Added 64-hex format check + cross-direction reuse check for `GROUP_TO_LOCATION_GRPC_KEY` via `grpc.keys.js`, plus whitespace/comma rejection on user JWTs.
- `services/group-service/src/workers/locationCleanup.js` — Strengthened startup key check via `assertDistinctHexKey`; exported `processCleanupJob` routing unsupported operations to `review_location_cleanup` with safe fallback if migration `015` is not installed.
- `services/group-service/src/middleware/error.middleware.js` — Implemented centralized JSON error handler (`400` malformed JSON, `413` payload too large, `415` unsupported encoding, sanitized `500`).
- `services/group-service/src/app.js` — Registered `errorHandler` after routes and JSON `404` handler.
- `services/group-service/src/services/group.service.js` — Added `MAX_GROUP_NAME_LENGTH = 100` and `MAX_GROUP_DESCRIPTION_LENGTH = 500` (ADR-010) across `createGroup` and `updateGroup`.
- `services/group-service/src/services/invitation.service.js` — Added `isDuplicatePendingInvitationError` matching `23505` with `uq_pending_group_recipient` across `constraint`/`message`/`details` (quoted or unquoted, word-bounded).
- `services/group-service/src/controllers/group.controller.js`, `invitation.controller.js`, `groupSettings.controller.js` — Sanitized error logging to `{ name, code }` on `500`s only.
- `proto/location.proto` — Fixed comment encoding (`ΓÇö` → `—`); wire contract unchanged.

### New / Untracked Files (Group-Owned)
- `services/group-service/src/grpc/grpc.keys.js` — Shared constant-time 64-hex validation and directional key-uniqueness helper across all 6 Group directional keys.
- `services/group-service/src/grpc/peer.client.js` — Shared opt-in TLS gRPC caller for Auth and Media (`defaults: false`, `longs: String`, 5s deadline, `grpc.enable_retries: 0`, uses `grpc.keys.js`).
- `services/group-service/src/grpc/auth.client.js` — Opt-in client (`getUserProfile`, `getUsersByIds`).
- `services/group-service/src/grpc/media.client.js` — Opt-in client (all 9 RPCs; `deleteGroupMedia` kept disconnected).
- `services/group-service/migrations/015_location_cleanup_review.sql` — Proposed additive migration (NOT applied) adding `review_location_cleanup` and guarding `claim_location_cleanup`.
- `services/group-service/tests/grpc-contract.test.mjs` — 34 Group-independent loopback TLS & `origin/develop`-compatible proto-sync contract tests.
- `services/group-service/tests/grpc-keys.test.mjs` — 4 regression tests for `grpc.keys.js`, `grpc.auth.js`, `location.client.js`, and `peer.client.js` key/JWT validation.
- `services/group-service/tests/rest-auth.test.mjs` — 5 regression tests for all 18 protected Group REST endpoints (401/503), actor identity derivation, body spoofing rejection, and `groupSettings` 400/403 enforcement.
- `services/group-service/tests/group-hardening.test.mjs` — 4 regression tests for `error.middleware.js`, 500-char description validation, `locationCleanup.js` `review`/retry/fallback, sanitized controller logs, and `isDuplicatePendingInvitationError`.
- `proto/auth.proto`, `proto/media.proto` — Canonical copies matching owning services.
- `AGENTS.md`, `services/group-service/AGENTS.md`, `GROUP-GRPC.md`, `docs/*.md` — Persistent project rules, status, requirements, tasks, ADRs, fixture plan, Auth proposal, diff summaries, `GROUP_SERVICE_REPORT.md`, and `PR_PREPARATION.md`.

---

## B. Cross-Service Changes & Unapplied Proposals

### Existing Local Media Edits in This Worktree (Preserved & Hardened)
- `services/media-service/.dockerignore`, `.env.example`, `src/server.js`, `src/grpc/groupClient.js`, `src/grpc/mediaServer.js`, `src/grpc/grpc.auth.js`, `src/proto/group.proto`, `src/services/groupService.js`, `tests/grpc-auth.test.mjs`.
- Note: Rebuilt separately as `circleup-media-service:grpc-tls-v3` (`bc88a58224b5`); running common container untouched.
- Cross-service Media-client test (excluded from Group-only commits): `services/group-service/tests/media-client-integration.test.mjs` (5/5 passing).
- **Unapplied proposal for Media owner** (see [docs/INTEGRATION.md](INTEGRATION.md)): fix `getGroupMediaCount` error swallowing in `services/media-service/src/services/mediaService.js`, wire REST routes to Supabase JWT + Group gRPC helpers (after shared REST auth coordination), and consider `USER node` + excluding `tests/` in `.dockerignore`.

### Existing Local Auth Edits in This Worktree (For Reference Only — Do Not Overwrite `33f08b5`)
- `services/auth-user-service/.dockerignore`, `.env.example`, `src/server.js`, `src/grpc/grpc.server.js`, `src/grpc/grpc.auth.js`, `src/grpc/handlers/auth.handler.js`, `tests/grpc-auth.test.mjs`.
- **Unapplied proposal for Auth owner**: see [docs/AUTH_PROPOSED_CHANGES.md](AUTH_PROPOSED_CHANGES.md) to port hardening into `origin/feature/auth-user` (`33f08b5`) while preserving all account lifecycle, migration, and Location client work.

### Unapplied Proposals for Location Owner
- `services/location-service/src/grpc/location.server.js`: enforce 64-hex format + case-insensitive `timingSafeEqual`, add reuse check across `AUTH_SERVICE_SECRET` / `GROUP_TO_LOCATION_GRPC_KEY` / `LOCATION_SERVICE_GRPC_KEY`, and fail startup if required keys are missing instead of using `||`.
- `proto/location.proto` vs `services/location-service/src/proto/location.proto`: schema-identical (mojibake comment fixed in `proto/location.proto`; only trailing newline differs).
