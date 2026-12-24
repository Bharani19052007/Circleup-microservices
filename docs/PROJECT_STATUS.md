# Project Status — CircleUp-Group-gRPC

Last updated: 2026-12-24
Branch: `feature/group-grpc-integration` (base `b7fe882` / `origin/develop`)
Working tree: Modified and untracked changes preserved (no commits/pushes/merges performed).

## Executive Summary

| Verification Layer | Status | Scope & Caveats |
|---|---|---|
| Automated loopback TLS / HTTP tests | **PASS — 47/47 Group-only, 69/69 full** | Group-only (47/47 verified standalone on `origin/develop` `b7fe882`: contract 34, keys 4, REST auth 5, hardening 4). Full cross-service suite adds `media-client-integration.test.mjs` (5), Media auth (8), Auth auth (9). Does **not** prove live Docker/Supabase integration. |
| Isolated Group Docker image (`circleup-group-service:grpc-hardened-v1`) | **PASS** | Image ID `75e19286ab2b`; non-root `node`, zero `.env*`/certs/keys inside; isolated `--read-only` smoke test passed `GET /health` (`200`), malformed JSON (`400` JSON), unauth `GET /api/groups` (`401`), and TLS `:50052` listening. Running common Group container untouched. |
| Isolated Media Docker image build (`circleup-media-service:grpc-tls-v3`) | **PASS** | Image ID `bc88a58224b5` built separately; `grpc-tls-v2` (`c6336f35df78`) and running `circleup-team-media-service-1` untouched. Verified security markers present and `.env*`/certs/keys excluded. |
| Isolated live Docker Group→Media gRPC (empty UUID) | **PASS — 22/22** | Real Group `media.client.js` + `peer.client.js` → `circleup-media-service:grpc-tls-v3` with shared Root CA, `media.crt`/`media.key`, and configured `GROUP_TO_MEDIA_GRPC_KEY`. Verified TLS, hostname check, untrusted CA rejection, auth/metadata/UUID/unknown-RPC rejection, and 6 read-only RPCs returning empty results from live Supabase. |
| Isolated live Docker Group→Media gRPC (populated UUID rows) | **BLOCKED (data gap)** | All 10 existing rows in Media's Supabase `media` table have non-UUID string IDs (`group_id` lengths 6 & 8; `uploaded_by` lengths 5 & 7), and `group_profile_media` has 0 rows. Non-zero totals, item mapping, thumbnails, and signed URLs are **not** yet live-verified. |
| Media mutation RPCs (`DeleteGroupMedia`, `UpdateGroupProfileMedia`, `DeleteGroupProfileMedia`) | **NOT LIVE-TESTED** | Intentionally skipped against shared DB. Middleware/auth/UUID/routing covered by automated loopback TLS tests only. |
| Auth `origin/feature/auth-user` (`33f08b5`) comparison | **COMPLETE** | Compatibility report prepared; local `services/auth-user-service` gRPC hardening overlaps and diverges from `33f08b5` (which also contains account suspension/deletion, last-admin protection, and Location client). **Do not merge or deploy without reconciliation.** |
| Cross-service security review | **COMPLETE** | All 6 configured directional keys in `group-service/.env` are unique 64-hex values; matching pairs confirmed in Media and Location `.env`. Code-level key-reuse gaps and Media `getGroupMediaCount` error-swallowing bug documented with proposed fixes. |
| Final code review & PR preparation | **PASS (Group-only local commits approved)** | Test coupling resolved (`media-client-integration.test.mjs` separated, zero assertions lost), Group-only snapshot **47/47** on `origin/develop`, full suite **69/69**, secret scan clean. See [docs/PR_PREPARATION.md](PR_PREPARATION.md). |
| Running common Docker containers | **UNTOUCHED** | No common container was stopped, restarted, or replaced. Temporary test container `circleup-media-verify-srv` and network `circleup-media-verify-net` were removed after testing. |

## Test Results Breakdown

### 1. Automated Loopback TLS / HTTP Tests (`47/47` Group-only; `69/69` full)

Command (Windows with Git OpenSSL):

```powershell
$env:OPENSSL_EXE='C:\Program Files\Git\usr\bin\openssl.exe'
node --test services/group-service/tests/grpc-contract.test.mjs services/group-service/tests/grpc-keys.test.mjs services/group-service/tests/rest-auth.test.mjs services/group-service/tests/group-hardening.test.mjs services/group-service/tests/media-client-integration.test.mjs services/media-service/tests/grpc-auth.test.mjs services/auth-user-service/tests/grpc-auth.test.mjs
```

- `services/group-service/tests/grpc-contract.test.mjs`: **34/34 passing** (Group-independent; verified standalone on `origin/develop`).
- `services/group-service/tests/grpc-keys.test.mjs`: **4/4 passing**.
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
- **Ready**: Full Group gRPC + REST hardening complete and verified (**64/64 automated tests**, isolated `circleup-group-service:grpc-hardened-v1` image smoke test passing). See [docs/GROUP_SERVICE_REPORT.md](GROUP_SERVICE_REPORT.md) for full inventories, commit plan, and PR description.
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
- **Active upstream state**: `origin/feature/auth-user` at `33f08b5` (no newer remote commits; already running in `circleup-team-auth-user-service-1` as `circleup-auth-integration:33f08b5`).
- **Action needed**: Review the compatibility report in [docs/INTEGRATION.md](INTEGRATION.md) comparing `33f08b5` against the local hardening in `CircleUp-Group-gRPC`. Port the missing security checks (RPC allowlist, UUID/batch validation, key-reuse check, sanitized errors, Promise-based fail-closed startup, `.dockerignore` hardening, `127.0.0.1` binding vs Tailscale IP `100.89.84.72`, and removing committed `certs/auth.crt` if unintended) into `feature/auth-user` while keeping all account suspension/deletion/last-admin/Location-client features intact.

### Location Service Owner
- **Status**: Existing Group↔Location TLS integration remains untouched and running in `circleup-team-location-service-1`.
- **Action needed**: Add directional key-reuse validation (`AUTH_SERVICE_SECRET` vs `GROUP_TO_LOCATION_GRPC_KEY` vs `LOCATION_SERVICE_GRPC_KEY`), enforce 64-hex key format with case-insensitive `timingSafeEqual`, and require each caller key explicitly when enabled rather than `||` check. Align with Group's future membership-generation guard before production cleanup worker use (per [cleanup-guide.md](../cleanup-guide.md)).
