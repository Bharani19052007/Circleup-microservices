# AGENTS.md — CircleUp Microservices (`CircleUp-Group-gRPC`)

## Purpose

This file establishes persistent operating rules, architecture boundaries, security invariants, and verification expectations for AI agents working in `CircleUp-Group-gRPC`.

> Note: No prior `AGENTS.md` existed in this repository or its git history. This file was created on 2026-12-24 from the verified state of branch `feature/group-grpc-integration` (base `b7fe882`).

## Workspace & Repository Layout

- **Active worktree**: `CircleUp-Group-gRPC` (branch `feature/group-grpc-integration`, branched from `origin/develop` at `b7fe882`).
- **Parent repo / other worktrees**: Do **not** modify `CircleUp-Team` or other worktrees from this workspace.
- **Canonical shared protos**: `proto/auth.proto`, `proto/group.proto`, `proto/location.proto`, `proto/media.proto`.
  - Keep `services/auth-user-service/src/proto/auth.proto` aligned with `proto/auth.proto`.
  - Keep `services/media-service/src/proto/media.proto` aligned with `proto/media.proto`.
  - Keep `services/media-service/src/proto/group.proto` and `services/location-service/src/proto/group.proto` aligned with `proto/group.proto`.
- **Services & ownership boundaries**:
  - `services/group-service/` — REST `3002`, gRPC `50052` (Group owner; see [services/group-service/AGENTS.md](services/group-service/AGENTS.md)).
  - `services/auth-user-service/` — REST `5001`, gRPC `50051` (Auth owner; active branch `origin/feature/auth-user` at `4e6a1f7` [Phase 1; Phase 2 pending] — **do not overwrite, merge, or deploy from this worktree**).
  - `services/media-service/` — REST `5004`, gRPC `50054` (Media owner — **do not silently modify business logic**; propose fixes via docs).
  - `services/location-service/` — REST `5000`, gRPC `50053` (Location owner).
  - `frontend/member-app/`, `frontend/admin-portal/` — React/Vite frontends.

## Mandatory Restrictions

1. Work strictly inside `CircleUp-Group-gRPC`. Never modify `CircleUp-Team`.
2. Preserve all modified and untracked files; never revert or overwrite existing work without explicit approval.
3. Never stop, restart, or replace running common Docker containers (`circleup-team-*`, `circleup-backend`, `circleup-frontend`).
4. Never modify shared Supabase databases or delete/mutate shared media, group, location, or auth data without approval.
5. Never expose secrets (`.env` contents, service keys, JWTs, private TLS keys, signed URLs, Supabase keys). Report only key names, format checks, lengths, or SHA-256 comparison groupings.
6. Never disable TLS verification (`NODE_TLS_REJECT_UNAUTHORIZED=0`, insecure channels, or production hostname overrides).
7. Never commit, push, merge, rebase, or deploy without explicit user approval.
8. Clean up only temporary Docker networks, containers, and files created by your own tests.
9. Never claim live integration success based only on mocked or loopback TLS tests. Distinguish:
   - Automated loopback TLS / mocked tests
   - Isolated live Docker tests against empty vs populated data
   - Full cross-service production/staging readiness
10. Keep `DeleteGroupMedia` disconnected from Group REST routes and workers until a durable authorized cleanup workflow is agreed and tested against disposable data.
11. Keep `AUTH_GRPC_ENABLED=false` in `docker-compose.yml` until Auth `4e6a1f7`/Phase 2 reconciliation (including missing `withMediaServiceAuth` export and `auth.proto` alignment), TLS cert mounts, key configuration, and Docker verification are complete.

## Security Rules (gRPC)

- **TLS**: All inter-service gRPC channels use one-way TLS verified against the shared Root CA (`circleup-ca.pem`, mounted at `/app/certs/circleup-ca.pem`) with matching DNS SAN hostnames (`group-service`, `media-service`, `auth-user-service`, `location-service`).
- **Directional service keys**: Every service-to-service direction uses a **distinct** 64-character hexadecimal key carried in `x-service-key` alongside `x-service-name`. Never reuse keys across directions or services.
- **Metadata handling**: Require exactly one `x-service-name` and one `x-service-key` value; reject duplicates, missing values, malformed keys, or unknown identities with `UNAUTHENTICATED`.
- **RPC allowlists**: Each server enforces an explicit RPC allowlist per calling service and returns `PERMISSION_DENIED` for unauthorized paths.
- **Input validation**: Validate UUID fields (`group_id`, `user_id`, `media_id`, `user_ids`) before executing business logic or DB calls. Bound batch sizes (Auth `GetUsersByIds`: 1–100).
- **User identity forwarding**: Calls that access user/group-scoped data on Group Service require a verified Supabase user JWT in `authorization: Bearer <token>` matching `request.user_id` (only `CheckGroupExists` is service-only). Service-to-service RPCs on Media and Auth carry no user JWT.
- **Error sanitization**: Return generic `INTERNAL` error details (`"Internal server error"`, `"Media operation failed"`, `"Auth operation failed"`); never leak raw database/storage error messages.
- **Docker hygiene**: Exclude `.env`, `.env.*`, `certs/`, `*.key`, `*.pem`, `*.crt`, `*.csr`, `*.pfx`, `*.p12` via `.dockerignore`. Mount private keys read-only at runtime only.
- **No gRPC on Tailscale Serve**: Keep gRPC ports on loopback/internal Docker network only.

## Verification Commands

Automated loopback TLS contract tests (Node 22.20+, OpenSSL 3; no live Supabase or destructive deletes):

```powershell
# On Windows with Git OpenSSL:
$env:OPENSSL_EXE='C:\Program Files\Git\usr\bin\openssl.exe'
# Group-only suite (independent of Auth/Media edits; 48/48 passing):
node --test services/group-service/tests/grpc-contract.test.mjs services/group-service/tests/grpc-keys.test.mjs services/group-service/tests/rest-auth.test.mjs services/group-service/tests/group-hardening.test.mjs
# Full cross-service integration suite (70/70 passing):
node --test services/group-service/tests/grpc-contract.test.mjs services/group-service/tests/grpc-keys.test.mjs services/group-service/tests/rest-auth.test.mjs services/group-service/tests/group-hardening.test.mjs services/group-service/tests/media-client-integration.test.mjs services/media-service/tests/grpc-auth.test.mjs services/auth-user-service/tests/grpc-auth.test.mjs
```

Current verified baseline (2026-12-24; PR #18 merged `0bd7153`, PR #19 Location merged `8369cc8`, PR #20 follow-up merged `5f688d4`):
- Group-only automated tests (verified standalone on `origin/develop` `8369cc8` with follow-up files): **48/48 passing** (Group contract: 34, Group keys incl. `AUTH_TO_GROUP_GRPC_KEY` alias/conflict: 5, Group REST auth: 5, Group hardening: 4). Location `service-auth.test.mjs` on `8369cc8`: **10/10 passing**.
- All 3 follow-up Group commits (`845b4a8`, `f812f9b`, `f72e67a`) are **merged into `origin/develop` via PR #20 (`5f688d4`)**.
- Integration strategy updated: dedicated hosted Supabase test project **cancelled**; using existing CircleUp Supabase project with strictly controlled disposable fixtures ([docs/SHARED_FIXTURE_PLAN.md](docs/SHARED_FIXTURE_PLAN.md)).
- Full cross-service loopback TLS / HTTP suite: **70/70 passing** (adds `media-client-integration.test.mjs`: 5, Media auth: 8, Auth auth: 9).
- Location `370dea6` unit tests (`service-auth.test.mjs`): **10/10 passing**; isolated Group–Location Docker TLS test (`circleup-group-service:grpc-hardened-v1` ↔ `circleup-location-service:370dea6-test`, real TLS/keys, **mocked** Supabase/JWT): **22/22 passing** (1 fail-closed startup check + 21 test-driver checks across all 5 RPCs).
- Isolated Group Docker image (`circleup-group-service:grpc-hardened-v2`, `e437f34bb565`): verified non-root `node`, zero secrets/env/certs inside, conflicting alias rejected on startup, `GET /health` `200`, Auth 6/6 RPCs over TLS (mock Supabase), Media/Location authz preserved, TLS hostname mismatch rejected.
- Isolated live Docker Group-to-Media test (`circleup-media-service:grpc-tls-v3`): **22/22 passing** (empty-UUID live Supabase reads + TLS/hostname/CA/auth/metadata/UUID/unknown-RPC checks). Populated UUID rows and mutation RPCs remain **unverified live**.
- Legacy `AUTH_SERVICE_GRPC_KEY` previously exposed must be treated as **compromised** and must **not** be reused for new isolated Auth integration; wait for the Auth developer's fresh coordinated `AUTH_TO_GROUP_GRPC_KEY`.

## Project Documentation Index

- [docs/PR_PREPARATION.md](docs/PR_PREPARATION.md) — Final review, migration 015 SQL/rollback, staging commands, PR text
- [docs/GROUP_SERVICE_REPORT.md](docs/GROUP_SERVICE_REPORT.md) — Final Group Service readiness report, inventories, commit plan, PR description
- [docs/PROJECT_STATUS.md](docs/PROJECT_STATUS.md) — Verified status snapshot & per-service owner reports
- [docs/REQUIREMENTS.md](docs/REQUIREMENTS.md) — Functional, security, proto, and deployment requirements
- [docs/TASKS.md](docs/TASKS.md) — Completed, pending, and blocked tasks by owner
- [docs/INTEGRATION.md](docs/INTEGRATION.md) — Integration matrix, Auth `33f08b5` compatibility report, live test report, and security review
- [docs/DECISIONS.md](docs/DECISIONS.md) — Architecture & integration decisions (ADRs)
- [docs/MEDIA_FIXTURE_PLAN.md](docs/MEDIA_FIXTURE_PLAN.md) — Disposable Media DB/storage fixture plan (awaiting approval)
- [docs/INTEGRATION_TEST_ENVIRONMENT.md](docs/INTEGRATION_TEST_ENVIRONMENT.md) — Prior environment comparison (dedicated hosted project **cancelled**; see `SHARED_FIXTURE_PLAN.md`)
- [docs/SHARED_FIXTURE_PLAN.md](docs/SHARED_FIXTURE_PLAN.md) — Active shared-fixture safety plan, read-only DB inventory (`PGRST106` SQL queries), Location proposal review, and side-effect classifications
- [docs/ACCEPTANCE_TEST_MATRIX.md](docs/ACCEPTANCE_TEST_MATRIX.md) — Unified Auth/Group/Location/Media acceptance test matrix
- [docs/AUTH_PROPOSED_CHANGES.md](docs/AUTH_PROPOSED_CHANGES.md) — Non-applied hardening proposal for Auth `33f08b5`
- [docs/DIFF_SUMMARY.md](docs/DIFF_SUMMARY.md) — Focused Group-owned vs cross-service diff summaries
- [GROUP-GRPC.md](GROUP-GRPC.md) — Concise Group gRPC integration quick reference
- [cleanup-guide.md](cleanup-guide.md) — Development Location cleanup outbox worker guide
