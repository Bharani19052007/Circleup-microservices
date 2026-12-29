# Project Status — CircleUp-Group-gRPC

Last updated: 2026-12-24
Branch: `feature/group-grpc-integration` @ `f812f9b` (PR #18 merged `0bd7153`, PR #19 Location merged `8369cc8`)
Working tree: Follow-up commits `845b4a8` + `f812f9b` pushed; local planning docs updated (uncommitted). 17 cross-service Auth/Media/`media-client-integration.test.mjs` files preserved untouched.

## Executive Summary

| Verification Layer | Status | Scope & Caveats |
|---|---|---|
| Automated loopback TLS / HTTP tests | **PASS — 48/48 Group-only, 70/70 full** | Group-only (48/48: contract 34, keys incl. `AUTH_TO_GROUP_GRPC_KEY` alias/conflict 5, REST auth 5, hardening 4). Full cross-service suite adds `media-client-integration.test.mjs` (5), Media auth (8), Auth auth (9). Does **not** prove live Docker/Supabase integration. |
| Isolated Group Docker image (`circleup-group-service:grpc-hardened-v2`) | **PASS** | Image ID `e437f34bb565`; non-root `node`, zero `.env*`/certs/keys inside; conflicting alias startup rejected; isolated `--read-only` Auth-to-Group TLS smoke test (mock Supabase) passed `/health` `200`, Auth 6/6 RPCs incl. migration 013 rules, negative checks, Media/Location authz preserved, hostname mismatch rejected. Prior `grpc-hardened-v1` and common containers untouched. |
| Isolated Media Docker image build (`circleup-media-service:grpc-tls-v3`) | **PASS** | Image ID `bc88a58224b5` built separately; `grpc-tls-v2` (`c6336f35df78`) and running `circleup-team-media-service-1` untouched. Verified security markers present and `.env*`/certs/keys excluded. |
| Isolated live Docker Group→Media gRPC (empty UUID) | **PASS — 22/22** | Real Group `media.client.js` + `peer.client.js` → `circleup-media-service:grpc-tls-v3` with shared Root CA, `media.crt`/`media.key`, and configured `GROUP_TO_MEDIA_GRPC_KEY`. Verified TLS, hostname check, untrusted CA rejection, auth/metadata/UUID/unknown-RPC rejection, and 6 read-only RPCs returning empty results from live Supabase. |
| Isolated Docker Group↔Location TLS (`370dea6`) | **PASS — 22/22 (+10/10 unit)** | Reconciled log count: **1** fail-closed startup check (PowerShell) + **21** test-driver checks (`SUMMARY \| passed=21 failed=0 total=21`). Unmodified `circleup-group-service:grpc-hardened-v1` ↔ `circleup-location-service:370dea6-test` (`24b58e3c09d1`) with **real** TLS certs, Root CA, and existing agreed keys, backed by **mocked** in-memory Supabase/JWT (zero shared DB calls). Covers all 5 RPCs, allowlist, hostname/CA/auth/duplicate-metadata/UUID rejections. |
| Isolated live Docker Group→Media gRPC (populated UUID rows) | **BLOCKED (data gap)** | All 10 existing rows in Media's Supabase `media` table have non-UUID string IDs (`group_id` lengths 6 & 8; `uploaded_by` lengths 5 & 7), and `group_profile_media` has 0 rows. Non-zero totals, item mapping, thumbnails, and signed URLs are **not** yet live-verified. |
| Media mutation RPCs (`DeleteGroupMedia`, `UpdateGroupProfileMedia`, `DeleteGroupProfileMedia`) | **NOT LIVE-TESTED** | Intentionally skipped against shared DB. Middleware/auth/UUID/routing covered by automated loopback TLS tests only. |
| Auth `origin/feature/auth-user` (`4e6a1f7` Phase 1) | **PHASE 1 PUSHED (2 bugs found); Phase 2 pending** | `4e6a1f7` adds `server.js` fail-closed startup, pairwise key checks (incl. `MEDIA_TO_AUTH_GRPC_KEY`), and `GetUserDetails`/`CheckUserStatus` handlers — **but** omits `withMediaServiceAuth` export from `grpc.auth.js` (startup crash!) and omits both RPCs from `src/proto/auth.proto`. No Auth-to-Group client yet (Phase 2 pending); fresh `AUTH_TO_GROUP_GRPC_KEY` not yet received. |
| Cross-service security review | **COMPLETE** | All 6 configured directional keys in `group-service/.env` are unique 64-hex values; matching pairs confirmed in Media and Location `.env`. Code-level key-reuse gaps and Media `getGroupMediaCount` error-swallowing bug documented with proposed fixes. |
| PR #18, PR #19 & follow-up PR | **PR #18 & #19 MERGED; follow-up PR ready** | PR #18 merged `66fc9e7`–`9608da2` at `0bd7153`; PR #19 merged Location `370dea6` at `8369cc8`. Follow-up Group commits `845b4a8` + `f812f9b` are pushed on `feature/group-grpc-integration` (verified **48/48** Group-only + **10/10** Location unit on `8369cc8`, **70/70** full, secret scan clean). New follow-up PR URL ready (`gh` CLI unavailable). |
| Integration test environment & matrix | **PLANNED (no resources provisioned)** | Evaluated single Free-tier hosted project `CircleUp-Integration-Test` (\$0/mo) as technically compatible for disposable synthetic testing (with logical-only RLS caveat and 7-day pause; local laptop has **15.8 GB total / 2.9 GB free RAM**). See [docs/INTEGRATION_TEST_ENVIRONMENT.md](INTEGRATION_TEST_ENVIRONMENT.md) and [docs/ACCEPTANCE_TEST_MATRIX.md](ACCEPTANCE_TEST_MATRIX.md). |
| Running common Docker containers | **UNTOUCHED** | No common container was stopped, restarted, or replaced. Temporary test container `circleup-media-verify-srv` and network `circleup-media-verify-net` were removed after testing. |

## Test Results Breakdown

### 1. Automated Loopback TLS / HTTP Tests (`48/48` Group-only; `70/70` full)

Command (Windows with Git OpenSSL):

```powershell
$env:OPENSSL_EXE='C:\Program Files\Git\usr\bin\openssl.exe'
node --test services/group-service/tests/grpc-contract.test.mjs services/group-service/tests/grpc-keys.test.mjs services/group-service/tests/rest-auth.test.mjs services/group-service/tests/group-hardening.test.mjs services/group-service/tests/media-client-integration.test.mjs services/media-service/tests/grpc-auth.test.mjs services/auth-user-service/tests/grpc-auth.test.mjs
```

- `services/group-service/tests/grpc-contract.test.mjs`: **34/34 passing** (Group-independent; uses `AUTH_TO_GROUP_GRPC_KEY`).
- `services/group-service/tests/grpc-keys.test.mjs`: **5/5 passing** (adds `resolveAuthToGroupKey`, deprecated alias, matching/conflicting alias, and reuse vs alias checks).
- `services/group-service/tests/rest-auth.test.mjs`: **5/5 passing** (all 18 protected endpoints).
- `services/group-service/tests/group-hardening.test.mjs`: **4/4 passing**.
- `services/group-service/tests/media-client-integration.test.mjs`: **5/5 passing** (cross-service Media-client suite; preserved untracked outside Group-only commits).
- `services/media-service/tests/grpc-auth.test.mjs`: **8/8 passing**.
- `services/auth-user-service/tests/grpc-auth.test.mjs`: **9/9 passing**.

### 2. Isolated Live Docker Group→Media Test (`22/22` passing; empty-UUID fixture)

- Container: `circleup-media-verify-srv` (`circleup-media-service:grpc-tls-v3`, removed after test)
- Client: `circleup-group-verify-cli` (`circleup-group-service:grpc-auth-v2` mounting local `media.client.js`, `peer.client.js`, `proto/media.proto`, auto-removed)
- Network: `circleup-media-verify-net` (removed after test)
- Passed:
  - 6 read-only RPCs against live Supabase with random non-existent UUID (`total_bytes=0`, `count=0`, `items=0`, `has_profile_media=false`)
  - TLS hostname mismatch rejection (`wrong-media-host:50054` → `UNAVAILABLE`)
  - TLS untrusted CA rejection (`UNAVAILABLE`)
  - 10 auth/identity/key/duplicate-metadata rejections (`UNAUTHENTICATED`)
  - 3 invalid UUID rejections including `UpdateGroupProfileMedia` blocked before DB (`INVALID_ARGUMENT`)
  - 1 unknown RPC path rejection (`UNIMPLEMENTED`)
- Skipped intentionally: `DeleteGroupMedia`, valid `UpdateGroupProfileMedia`, `DeleteGroupProfileMedia` (shared DB safety).
- Not yet live-verified: populated UUID row reads + signed URLs (blocked by legacy non-UUID test data in shared Media DB).

## Integration Status Report by Service Owner

### Group Service Owner
- **Ready**: Full Group gRPC + REST hardening + `AUTH_TO_GROUP_GRPC_KEY` standardization complete and verified (**48/48 Group-only**, **70/70 full**, isolated `circleup-group-service:grpc-hardened-v2` image smoke test passing with mock Supabase). See [docs/GROUP_SERVICE_REPORT.md](GROUP_SERVICE_REPORT.md) for inventories.
- **Pending (blocked on approval / product requirements)**: Applying proposed migration `015_location_cleanup_review.sql`, disposable Media fixture ([docs/MEDIA_FIXTURE_PLAN.md](MEDIA_FIXTURE_PLAN.md)), migration `013` REST admin endpoints, Auth profile enrichment on `getGroupMembers`, migration `006` trigger `REVOKE`, and `DeleteGroupMedia` durable outbox design.

### Media Service Owner
- **Ready (in `circleup-media-service:grpc-tls-v3`, NOT yet deployed to common container)**: TLS gRPC server, `x-service-name`/`x-service-key` auth, explicit 9-RPC allowlist, UUID checks, sanitized `INTERNAL` errors, `NOT_FOUND` mapping on `UpdateGroupProfileMedia`, fail-closed startup, hardened `.dockerignore`.
- **Action needed**:
  1. Seed or designate an isolated/disposable UUID-based test group + member + image + `group_profile_media` row so the 6 read-only RPCs (including signed URLs/thumbnails) and 3 mutation RPCs can be verified live without touching legacy rows.
  2. Fix `getGroupMediaCount` silent error swallowing in `services/media-service/src/services/mediaService.js` (proposed fix in [docs/INTEGRATION.md](INTEGRATION.md)).
  3. Wire Media REST routes (`mediaRoutes.js` / `mediaController.js`) to Supabase JWT verification + Group gRPC helpers (`checkMembership`, `checkGroupPermission`, `getStorageLimit`, `checkFeatureEnabled`, `getGroupRules`) in a separate change.
  4. Review running Media Dockerfile as non-root (`USER node`) and keeping `tests/` out of the image via `.dockerignore`.
  5. Note: `services/media-service/certs/circleup-ca.pem` has the same CA fingerprint as `AppData/Local/CircleUp/media-integration-tls/circleup-ca.pem` (different line endings); the common container mount only has `circleup-ca.pem` unless `media.crt`/`media.key` are mounted at cutover.

### Auth Service Owner
- **Active upstream state**: `origin/feature/auth-user` moved to **`4e6a1f7ebb59d9af02a8c0b97f4d13c51b298957`** (Phase 1 hardening; Phase 2 Auth-to-Group client **not** yet pushed). Group-side `AUTH_TO_GROUP_GRPC_KEY` standardization (with deprecated alias `AUTH_SERVICE_GRPC_KEY`) is ready and tested (**48/48** Group-only on `8369cc8`, **70/70** full, `grpc-hardened-v2` Docker TLS Auth 6/6 RPC smoke test with mock Supabase).
- **Critical Phase 1 (`4e6a1f7`) findings**: (1) `grpc.server.js` imports `withMediaServiceAuth` from `grpc.auth.js`, which only exports `withGroupServiceAuth` (runtime `SyntaxError` when gRPC starts); (2) `grpc.server.js` registers `GetUserDetails` and `CheckUserStatus`, neither of which exists in `src/proto/auth.proto`; (3) `MEDIA_TO_AUTH_GRPC_KEY` is now required at startup but absent from `.env.example`; (4) base `CREATE TABLE public.profiles` DDL is still missing from Git.
- **Action needed**: Fix the `4e6a1f7` `grpc.auth.js`/`auth.proto` mismatches, export base `public.profiles` DDL, push Auth Phase 2 branch/commit, and securely deliver a **fresh** agreed `AUTH_TO_GROUP_GRPC_KEY` (do **not** reuse legacy `AUTH_SERVICE_GRPC_KEY`). See [docs/INTEGRATION.md](INTEGRATION.md) for cross-laptop TLS setup.

### Location Service Owner
- **Status**: `origin/feature/location` updated to **`370dea6a92ca215882710b54c8d594b7281d8f1e`** (hardened `service-auth.js`, 64-hex + pairwise uniqueness + fail-closed startup + strict `group.client.js`, **10/10** unit tests). Isolated Docker Group↔Location test with existing agreed keys & mock Supabase passed **22/22** across all 5 RPCs.
- **Note / remaining**: `services/location-service/.env` lacks `AUTH_SERVICE_SECRET` (present in `AppData/Local/CircleUp/integration-config/location-integration.env`, matching `auth-integration.env`; note `group-service/.env` holds a *different* unused `AUTH_SERVICE_SECRET` value — do not copy it over). Real Supabase Auth JWT + disposable DB testing and membership-generation guard before production cleanup remain pending. Running common `circleup-team-location-service-1` untouched.

## 2026-12-26 Group calling update

Group now has an opt-in LiveKit module, isolated demo, proposed migration 016 and standalone restricted deployment template. [Test report](LIVEKIT_TEST_REPORT.md) records 84 standard checks plus one archived Auth client check, embedded SQL and local two-participant synthetic WebRTC. Auth Phase 2 currently restricts CheckUserStatus to Media. Calling remains disabled. No shared migration, data change, deployment or cross-laptop verification. See [current audit](INTEGRATION.md) for findings superseding earlier peer snapshots.

## Phase 2 review, 2026-12-26

Approved calling policy implemented. OWNER and MEMBER may start. OWNER alone may end for everyone. Voice requires VOICE_CALLS. Video requires VOICE_CALLS and VIDEO_CALLS. 27 HTTP routes including seven optional routes, 22 gRPC contracts, 90 standard regressions and 91 with the archived client passed. Isolated Docker, PostgreSQL 17 and native REST to WebRTC checks passed with qualifications in [the test report](LIVEKIT_TEST_REPORT.md). Unexpired token replay and SDK signaling URL credentials remain material risks. Neither 015 nor 016 was applied to shared infrastructure. Calling remains disabled and release is blocked.

Final verification supersedes the preceding counts. 91/91 standard and 92/92 including archived Auth passed after isolating participant failures. See [evidence](LIVEKIT_TEST_REPORT.md#final-verification) and [review scope](GROUP_RELEASE_REVIEW.md#review-scope). Release remains blocked.

## Phase 3 local candidate

[Local release candidate](GROUP_RELEASE_REVIEW.md#phase-3-candidate) built from develop plus Group-owned files. Clean regression 72/72 and 73/73 with archived Auth. Development 94/94 and 95/95. The approved roles and 27 REST / 22 RPC inventory are unchanged. [Actual replay results](LIVEKIT_TEST_REPORT.md#phase-3) demonstrate unauthorized bidirectional audio with a refreshed credential after suspension. Keep LiveKit disabled. Shared data, gateway, physical device and cross-laptop acceptance remain unverified. No staging, deployment or rotation.

## Phase 4 update (2026-12-26)

Added `revokeTokenTs` to `evict()`, enabled `token_revocation` in `demo/livekit.yaml`, hardened mid-session `requestId.js` (`req.path`, `x-request-id` validation), and created [AGENT_HANDOVER.md](AGENT_HANDOVER.md). Verified **95/95** dev, **96/96** dev+Auth archive, **73/73** clean, **74/74** clean+Auth archive, `npm audit` **0**, and `docker-smoke.mjs` pass on `circleup-group-service:rc-phase4dev2` (`85fa08a36a1d`; retained `rc-32ab2163592272` untouched). Empirical `v1.14.1` testing confirmed connected post-eviction `401 invalid token: revoked`, absent-participant silent `200` no-op, and pre-notification blind window still open. Staging manifest updated to **40** paths (adds `requestId.js`). Keep `LIVEKIT_ENABLED=false`.

## Phase 5 update (2026-12-26)

Diagnosed restarting `circleup-team-group-service-1` (`1.0.0`, `8047dd833338`, untouched): crash-loops (`exit 1`) on conflicting `AUTH_TO_GROUP_GRPC_KEY` vs deprecated `AUTH_SERVICE_GRPC_KEY` loaded from `CircleUp-Group-gRPC/docker-compose.yml`. Auth remote advanced to `9fb8c07` (adds unhardened `requestId.js` using `req.originalUrl`, sets `AUTH_GRPC_ENABLED=true`, binds REST to `0.0.0.0`; still lacks `CheckUserStatus` Group allowlist, canonical `proto/auth.proto` sync, and push notifications). Multi-node LiveKit `v1.14.1` + `redis:7-alpine` AOF lab verified **Trials 2–5 `401/401`** across Node A/B and restarts, **but reproduced a critical Trial 1 `200/200` anomaly** even with the Redis key stored (plus absent-participant silent `200`). Drafted [AUTH_LIFECYCLE_NOTIFICATIONS.md](AUTH_LIFECYCLE_NOTIFICATIONS.md) proposal. Dev regression **95/95 pass**; canary log check **0 hits**. Keep `LIVEKIT_ENABLED=false`.

## Phase 6 update (2026-12-26)

Prepared clean detached Group release worktree from `origin/feature/group-grpc-integration` (`f72e67a`, excluding local Auth commit `7fabfc6`, which remains preserved): **40 core paths + 2 sanitized optional docs**, `npm ci` (`0` vulnerabilities), **73/73** clean Group-only tests pass, `0` real secrets in 42-path scan, Tailscale IPs redacted from `GROUP_RELEASE_REVIEW.md:46`. Diagnosed restarting `circleup-team-auth-user-service-1` (`4b3c0fddffe0`, `RestartCount=39`, `ENOENT: ./certs/auth-service.key` — only `circleup-ca.pem` mounted while `AUTH_GRPC_ENABLED=true`). Detected `SUPABASE_SECRET_KEY` mismatch between Group (`len:42`) and `location-cleanup-worker` (`len:41`, matches Media). Resolved LiveKit `v1.14.1` anomalies: `AccessToken.notBefore` is a no-op in `livekit-server-sdk@2.21.0` (Trial 1 `200` was same-second `nbf === revokeTokenTs`), and absent-participant revocation **does** work with explicit `revokeTokenTs` (`401/401` on Node A & B). Hardened [AUTH_LIFECYCLE_NOTIFICATIONS.md](AUTH_LIFECYCLE_NOTIFICATIONS.md) with durable `eviction_status` crash-safe ack semantics. External Group recovery package validated via `docker compose config`. Keep `LIVEKIT_ENABLED=false`.

## Phase 7 update (2026-12-26)

Implemented Group-side same-second (`nowSec + 1` with bounded rejoin wait + re-auth + concurrent `join`/`evict` check) and absent-participant revocation (`leave` unconditional `evict()`, `sync()` disconnected unrevoked check, `pendingRevocations` retry on `sweep()`). Pre-fix TDD: `20/30` (10 fail) → post-fix `30/30`. Clean release worktree (`f72e67a`, `42` paths, `7fabfc6` excluded): **`83/83` pass**. Built & verified **`circleup-group-service:rc-p787976ec3`** (`sha256:f4f4d5f9c3d4...`, snapshot `87976ec3...`, `docker-smoke.mjs` exit `0`, `stop -t 30` exit `0`, conflict/canary PASS; prior RC images untouched). LiveKit `v1.14.1` + Redis AOF Phase 7 matrix: same-second `orig`/`refr`, absent, repeated, Node A restart, and Redis restart all **`401/401`**; fresh rejoin at `T+1` **`200/200`**. Chrome-on-Docker-Desktop Windows hit loopback NAT ICE PC failure (`could not establish pc connection`); native `LIVEKIT_BIN` absent. Recovery package updated to `rc-p787976ec3` (`config --quiet` exit `0`). Keep `LIVEKIT_ENABLED=false`.
