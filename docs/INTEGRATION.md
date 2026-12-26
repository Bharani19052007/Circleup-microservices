# Integration & Security Report — CircleUp-Group-gRPC

Last updated: 2026-12-24

## 1. Service Communication & Proto Matrix

| Direction | Proto Service | Port | Key Env Var | Auth / User JWT | Current State |
|---|---|---|---|---|---|
| Media → Group | `circleup.group.v1.GroupService` | `50052` | `MEDIA_SERVICE_GRPC_KEY` | `x-service-name=media-service`, JWT required except `CheckGroupExists` | Implemented & loopback-tested (34/34). Media REST routes not yet calling helpers. |
| Location → Group | `circleup.group.v1.GroupService` | `50052` | `LOCATION_SERVICE_GRPC_KEY` | `x-service-name=location-service`, `CheckMembership` only, JWT required | `origin/feature/location` (`370dea6`) passed **10/10** unit + **22/22** isolated Group↔Location Docker TLS tests (mock Supabase). Common container untouched. |
| Auth → Group | `circleup.group.v1.GroupService` | `50052` | `AUTH_TO_GROUP_GRPC_KEY` *(deprecated alias: `AUTH_SERVICE_GRPC_KEY`)* | `x-service-name=auth-user-service`, 6 RPCs allowlisted, JWT required except `CheckGroupExists` | Standardized & verified (`48/48` Group-only, `70/70` full, `grpc-hardened-v2` TLS mock-Supabase check). **Auth Phase 2 not yet pushed** (`origin/feature/auth-user` still `33f08b5`). |
| Group → Location | `circleup.location.v1.LocationService` | `50053` | `GROUP_TO_LOCATION_GRPC_KEY` | `x-service-name=group-service`; JWT on `Get*` reads only | `origin/feature/location` (`370dea6`) + Group `grpc-hardened-v1` passed **22/22** isolated Docker TLS tests across all 4 RPCs (mock Supabase). |
| Group → Media | `media.MediaService` | `50054` | `GROUP_TO_MEDIA_GRPC_KEY` | `x-service-name=group-service`, no user JWT, 9-RPC allowlist | Opt-in client + secured server built as `circleup-media-service:grpc-tls-v3`. Loopback TLS (8/8) + isolated live Docker empty-UUID check (22/22) passed. `DeleteGroupMedia` kept disconnected. |
| Group → Auth | `circleup.auth.v1.AuthService` | `50051` | `GROUP_TO_AUTH_GRPC_KEY` | `x-service-name=group-service`, no user JWT, 2-RPC allowlist | Opt-in client + local Auth server hardening loopback-tested (9/9). **Diverges from `origin/feature/auth-user` (`33f08b5`); keep `AUTH_GRPC_ENABLED=false` until reconciled.** |
| Auth → Location | `circleup.location.v1.LocationService` | `50053` | `AUTH_SERVICE_SECRET` | `x-service-name=auth-user-service`, `StopUserLocationSharing` only | Implemented in `origin/feature/auth-user` (`33f08b5`); **absent** in `CircleUp-Group-gRPC`. |

Canonical protos: `proto/auth.proto`, `proto/group.proto`, `proto/location.proto`, `proto/media.proto`. Contract test verifies `proto/group.proto` == Media's copy, `proto/auth.proto` == Auth's copy, `proto/media.proto` == Media's copy.

Note on proto-loader defaults: Group's `peer.client.js` loads protos with `defaults: false` and `longs: String`, so proto3 default scalar values (`0`, `""`, `[]`) may arrive as `undefined` on consumers of `auth.client.js` and `media.client.js`.

---

## 2. Task 2 — Auth Compatibility Report (`CircleUp-Group-gRPC` vs `origin/feature/auth-user` @ `33f08b5`)

Remote check (`git ls-remote origin refs/heads/feature/auth-user refs/heads/develop`):
- `origin/feature/auth-user`: **`33f08b5c1dd3e93062c8a3a138aef39fcc4c6225`** (no newer commits; dated 2026-12-24 09:52:14 +0530; running in `circleup-team-auth-user-service-1` as `circleup-auth-integration:33f08b5`).
- `origin/develop`: `b7fe882ef1b7ec9672959f5bba0114ecd090399e` (base of `CircleUp-Group-gRPC`).

### A. Duplicate / Overlapping Implementations (Do Not Blindly Merge)

| File | Local (`CircleUp-Group-gRPC`) | Upstream (`33f08b5`) | Key Differences / Conflict |
|---|---|---|---|
| `src/grpc/grpc.auth.js` | 64-hex key validation at load time, rejects reuse vs `AUTH_SERVICE_GRPC_KEY`, exact metadata (no `.trim()`), explicit 2-RPC allowlist, UUID & batch-size (1–100) validation, `try/catch` sanitized `INTERNAL` (`"Auth operation failed"`). | Checks `GROUP_TO_AUTH_GRPC_KEY` at call time only, `.trim()`s metadata, **no** RPC allowlist, **no** key-reuse check, **no** UUID/batch validation, **no** `try/catch` error sanitization. | **Semantic & merge conflict** — local is stricter and safer; keep local behavior. |
| `src/grpc/grpc.server.js` | Wraps both RPCs with request validators, `startGrpcServer()` returns a Promise (rejects on bind error), requires `GRPC_TLS_CERT_PATH`/`GRPC_TLS_KEY_PATH` explicitly, no deprecated `grpcServer.start()`. | Validates `GRPC_PORT`, `GROUP_TO_AUTH_GRPC_KEY`, cert/key existence; defaults to `certs/auth.crt` and **`certs/auth-service.key`**; calls deprecated `grpcServer.start()`; callback-only `bindAsync` (logs error, does **not** fail process). | **Merge conflict + key filename mismatch** (`auth-service.key` vs local `.env.example`'s `auth.key`). |
| `src/server.js` | `import "dotenv/config"`, awaits `startGrpcServer()` **before** `app.listen()`, exits `1` on failure when `AUTH_GRPC_ENABLED=true`. | Uses explicit `dotenv.config({ path: "../.env" })` + dynamic `await import("./app.js")`, starts `app.listen()` **unconditionally before** `bindAsync` resolves, does not `await startGrpcServer()`. | **Merge conflict** — local fails closed cleanly. |
| `src/grpc/handlers/auth.handler.js` | Maps `PGRST116`→`NOT_FOUND`, other DB errors→`INTERNAL` (`"Failed to retrieve user profile"`), deduplicates `user_ids` (case-insensitive), uses `grpc.status.*`. | Untouched in `33f08b5` (still maps all `GetUserProfile` errors including DB outages to `code: 5` `NOT_FOUND`). | Safe improvement to port to Auth branch. |
| `.dockerignore` | Excludes `.env`, `.env.*`, `certs/`, `**/*.key`, `**/*.pem`, `**/*.crt`, `**/*.csr`, `**/*.pfx`, `**/*.p12`. | Excludes only `.env.*`, `certs/*.key`, `certs/*.csr` (allows `.pem`/`.crt`/`.pfx`/`.p12`). | **Merge conflict** — prefer local stricter list. |
| `.env.example` | Documents `AUTH_GRPC_ENABLED=false`, `GRPC_TLS_KEY_PATH=/app/certs/auth.key`, `GROUP_TO_AUTH_GRPC_KEY`, optional `AUTH_SERVICE_GRPC_KEY`. | Documents `GRPC_TLS_KEY_PATH=/app/certs/auth-service.key`, `LOCATION_SERVICE_*`, `AUTH_SERVICE_SECRET`, `AUTH_GRPC_ENABLED=false`. | Combine both variable sets after aligning cert key filename. |

### B. Features Present ONLY in `origin/feature/auth-user` (`33f08b5`) — Missing Locally

1. **Account lifecycle & suspension**:
   - `DELETE /account`, `DELETE /account/:userId`
   - `PATCH /account/suspend`, `PATCH /account/:userId/suspend`
   - `PATCH /account/:userId/reactivate` (admin-only)
   - `middleware/authorizeAccountAction.js`, `middleware/authorizeAdmin.js`, `utils/errors.js` (`AppError`, `isValidUuid`)
   - `profiles.status === "suspended"` & `error.code === "user_banned"` checks in `auth.middleware.js`, `loginUser`, and `refreshUserSession`
   - Field allowlist on `updateProfile` (`full_name`, `username`, `bio`, `avatar_url`)
2. **Last-active-admin protection migrations & RPCs**:
   - `migrations/001_add_profile_suspension_status.sql`
   - `migrations/002_last_admin_protection.sql` (`assert_admin_action_allowed`, `suspend_profile_guarded`, advisory-lock triggers)
3. **Auth → Location gRPC client**:
   - `src/grpc/client/location.client.js` & `location.proto` (subset matching `proto/location.proto` field numbers/enums for `StopUserLocationSharing`; uses `AUTH_SERVICE_SECRET`, retries retryable gRPC codes up to 3 attempts, disallows `grpc.ssl_target_name_override` outside `development`/`test`).
4. **Tests & Docker improvements**:
   - `tests/fault-injection.test.mjs` (464 lines)
   - `Dockerfile` adds `ENV NODE_ENV=production`, `npm cache clean --force`, `HEALTHCHECK` against `/api/auth/test`.
   - Updated `src/grpc/client/test-client.js` to TLS + `x-service-name`/`x-service-key` (note: uses `grpc.ssl_target_name_override: "auth-user-service"` for localhost manual testing).

### C. Incompatible / Risky Changes in `33f08b5`

1. **`docker-compose.yml` REST binding**: Changes `127.0.0.1:5001:5001` → **`100.89.84.72:5001:5001`** (Tailscale IP). Confirm whether exposing Auth REST on Tailscale IP is intentional before merging.
2. **Committed certificates**: `33f08b5` commits `services/auth-user-service/certs/auth.crt` and `services/auth-user-service/certs/circleup-ca.pem`. Confirm repo policy (private keys are not committed, only public certs, though mounting runtime certs from outside the repo matches Group/Location).
3. **Key filename mismatch**: `33f08b5` expects `/app/certs/auth-service.key`; local `.env.example` expects `/app/certs/auth.key`.
4. **Key-reuse gap**: `33f08b5` has no startup check ensuring `GROUP_TO_AUTH_GRPC_KEY` differs from `AUTH_SERVICE_SECRET` and `AUTH_SERVICE_GRPC_KEY`.
5. **Non-canonical `location.proto`**: `33f08b5` adds `services/auth-user-service/src/grpc/client/location.proto` instead of referencing `proto/location.proto` (currently compatible subset, risk of drift).
6. **Env file gap in `CircleUp-Group-gRPC`**: Local `services/auth-user-service/.env` only contains `SUPABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY`, `SUPABASE_PUBLISHABLE_KEY`, `PORT`.

### D. Proposed Action Plan for Auth Developer (on `feature/auth-user`)

1. Keep all `33f08b5` account suspension/deletion/reactivation, migrations, `location.client.js`, middleware, `Dockerfile`, and `fault-injection.test.mjs` intact.
2. Port local hardening from `CircleUp-Group-gRPC` into `feature/auth-user`:
   - `src/grpc/grpc.auth.js`: load-time 64-hex validation, reuse check against `AUTH_SERVICE_GRPC_KEY` **and** `AUTH_SERVICE_SECRET`, exact metadata (remove `.trim()`), explicit 2-RPC allowlist, UUID & batch-size (1–100) validation, sanitized `INTERNAL` catch.
   - `src/grpc/grpc.server.js`: Promise-returning `bindAsync`, remove deprecated `grpcServer.start()`, attach `validateUserId`/`validateUserIds`, reconcile `auth-service.key` vs `auth.key` convention.
   - `src/server.js`: await `startGrpcServer()` before `app.listen()` and exit non-zero on failure when `AUTH_GRPC_ENABLED=true`.
   - `src/grpc/handlers/auth.handler.js`: map `PGRST116`→`NOT_FOUND`, other errors→`INTERNAL`, deduplicate `user_ids`.
   - `.dockerignore`: exclude `certs/` and `**/*.{key,pem,crt,csr,pfx,p12}`.
   - `.env.example`: combine `LOCATION_SERVICE_*` / `AUTH_SERVICE_SECRET` with `AUTH_SERVICE_GRPC_KEY`.
3. Add `services/auth-user-service/tests/grpc-auth.test.mjs` alongside `fault-injection.test.mjs`.
4. Confirm `100.89.84.72:5001` vs `127.0.0.1:5001` binding and whether `certs/auth.crt` should remain tracked.
5. Keep `AUTH_GRPC_ENABLED=false` in shared `docker-compose.yml` until live Group↔Auth TLS Docker verification passes.

---

## 3. Task 3 & Task 4 — Media v3 Build & Isolated Live Docker Verification

### Image Build & Security Inspection
- Built **`circleup-media-service:grpc-tls-v3`** (`bc88a58224b5`) from `services/media-service`.
- Untouched existing images: `circleup-media-service:grpc-tls-v2` (`c6336f35df78`), `circleup-team-media-service:latest` (`67d4805101eb`).
- Untouched running container: `circleup-team-media-service-1`.
- Excluded-file scan inside image `/app` (outside `node_modules`): **0** matches for `.env*`, `certs`, `*.key`, `*.pem`, `*.crt`, `*.csr`, `*.pfx`, `*.p12`.
- Security markers verified inside image:
  - `ALLOWED_METHODS`: present (2 occurrences) in `/app/src/grpc/grpc.auth.js`.
  - `"Media operation failed"`: present (9 occurrences) in `/app/src/grpc/mediaServer.js`.
  - `"Media not found in this group"`: present (1 occurrence) in `/app/src/grpc/mediaServer.js`.
  - `await startMediaGrpcServer`: present (1 occurrence) in `/app/src/server.js`.

### Shared Cert & CA Verification (Public Metadata Only)
- `AppData/Local/CircleUp/media-integration-tls/media.crt`: `CN=media-service`, `SAN=DNS:media-service`, issuer `CircleUp Development Root CA`, valid `2026-12-24 05:40:45 GMT` to `2027-03-24 05:40:45 GMT`.
- Root CA SHA-256 fingerprint matches identically across `media-integration-tls/circleup-ca.pem`, `group-tls/circleup-ca.pem`, and `services/media-service/certs/circleup-ca.pem` (`EA:6E:76:49:...:A0:F9:CF`; file hash difference in repo copy is line endings only).

### Isolated Live Docker Test Results (`22/22` passed; empty-UUID fixture)
- Temporary network: `circleup-media-verify-net` (removed after test).
- Temporary server: `circleup-media-verify-srv` (`circleup-media-service:grpc-tls-v3`, aliases `media-service` and `wrong-media-host`, removed after test).
- Temporary client: `circleup-group-verify-cli` (`circleup-group-service:grpc-auth-v2` with local `media.client.js`, `peer.client.js`, `proto/media.proto` mounted read-only, auto-removed).
- Read-only Supabase data probe: `media` had 10 rows — **0 UUID rows** (`group_id`: 9 × length-6 strings, 1 × length-8 string; `uploaded_by`: 9 × length-5 strings, 1 × length-7 string); `group_profile_media` had **0 rows**.
- Passed checks:
  - `GetGroupStorageUsage`, `GetGroupMediaCount`, `GetGroupMediaSummary`, `GetMemberStorageUsage`, `GetGroupMedia`, `GetGroupProfileMedia` (all returned consistent empty results from live Supabase for a valid random UUID).
  - TLS hostname mismatch (`wrong-media-host:50054`) rejected (`UNAVAILABLE`).
  - Untrusted CA rejected (`UNAVAILABLE`).
  - Missing/wrong/malformed/reused-direction (`MEDIA_SERVICE_GRPC_KEY`) keys, wrong identities (`media-service`, `auth-user-service`, `location-service`), and duplicate `x-service-name`/`x-service-key` metadata rejected (`UNAUTHENTICATED`).
  - Invalid `group_id`, invalid `user_id` (`GetMemberStorageUsage`), and invalid `media_id` (`UpdateGroupProfileMedia`, blocked before DB) rejected (`INVALID_ARGUMENT`).
  - Unknown RPC `/media.MediaService/NonExistentRpc` rejected (`UNIMPLEMENTED`).
- **Skipped intentionally on shared DB**: `DeleteGroupMedia`, valid `UpdateGroupProfileMedia`, `DeleteGroupProfileMedia` (covered for middleware/auth/UUID/routing in `services/media-service/tests/grpc-auth.test.mjs`).
- **Remaining live requirement**: Verify the 6 read-only RPCs against a UUID-backed test group/member with an uploaded image, thumbnail, and `group_profile_media` row, and verify the 3 mutation RPCs against a disposable Supabase DB + storage fixture.

---

## 4. Task 5 — Cross-Service Security Review

### A. Directional Service-Key Uniqueness Audit (SHA-256 Hash Comparison Only; Zero Secrets Exposed)

Checked across `services/{auth-user,group,location,media}-service/.env`:
- All 6 directional keys in `group-service/.env` are valid 64-hex values and **mutually distinct**.
- Confirmed matching pairs:
  - `group-service:MEDIA_SERVICE_GRPC_KEY` == `media-service:MEDIA_SERVICE_GRPC_KEY`
  - `group-service:GROUP_TO_LOCATION_GRPC_KEY` == `location-service:GROUP_TO_LOCATION_GRPC_KEY`
  - `group-service:LOCATION_SERVICE_GRPC_KEY` == `location-service:LOCATION_SERVICE_GRPC_KEY`
  - `group-service:GROUP_TO_MEDIA_GRPC_KEY` == `media-service:GROUP_TO_MEDIA_GRPC_KEY`
- Keys present only in `group-service/.env` (missing in local worktree peer `.env`):
  - `group-service:AUTH_SERVICE_GRPC_KEY`
  - `group-service:GROUP_TO_AUTH_GRPC_KEY`
- `location-service:GROUP_SERVICE_KEY` is empty (unused legacy var). `AUTH_SERVICE_SECRET` is not set in local `CircleUp-Group-gRPC` `.env` files.
- **No keys rotated.**

### B. Code-Level Key Validation Gaps

1. **Group Service (`services/group-service/src/grpc/grpc.keys.js`, `grpc.auth.js`, `peer.client.js`, `location.client.js`, `locationCleanup.js`) — RESOLVED**:
   - Extracted shared constant-time 64-hex validation and cross-direction uniqueness helper `grpc.keys.js`.
   - `grpc.auth.js` now checks `MEDIA_SERVICE_GRPC_KEY`, `LOCATION_SERVICE_GRPC_KEY`, and `AUTH_SERVICE_GRPC_KEY` against all 5 other directional keys at startup.
   - `peer.client.js` and `location.client.js` validate 64-hex format and cross-direction uniqueness on every call; `location.client.js` also rejects JWTs containing whitespace or commas.
   - `locationCleanup.js` validates `GROUP_TO_LOCATION_GRPC_KEY` at startup.
   - Minor note: `grpc.auth.js` retains `.trim()` on metadata values for backward compatibility; Media and Auth enforce exact untrimmed values.
2. **Location Service (`origin/feature/location` @ `370dea6a92ca215882710b54c8d594b7281d8f1e`) — HARDENED & VERIFIED IN ISOLATION**:
   - `service-auth.js` enforces 64-hex format + pairwise case-insensitive `timingSafeEqual` uniqueness across `LOCATION_SERVICE_GRPC_KEY`, `GROUP_TO_LOCATION_GRPC_KEY`, and `AUTH_SERVICE_SECRET`; `location.server.js` fails closed at startup; `group.client.js` requires `GRPC_SERVICE_NAME === 'location-service'` and validates `LOCATION_SERVICE_GRPC_KEY`.
   - Unit suite `tests/service-auth.test.mjs`: **10/10 passing**.
   - Isolated Docker Group↔Location TLS check (`circleup-group-service:grpc-hardened-v1` ↔ `circleup-location-service:370dea6-test`, real TLS/certs/keys, **mocked** in-memory Supabase/JWT): **22/22 passing** (1 fail-closed startup check rejecting missing `AUTH_SERVICE_SECRET` + 21 test-driver checks across all 5 RPCs, allowlist denying other 5 Group RPCs, `GetGroupLiveLocations`/`GetGroupPins` callbacks, `StopMemberLocation` idempotency, `DeleteGroupLocationData` mock cleanup, `StopUserLocationSharing` rejecting `group-service`, TLS hostname mismatch & untrusted CA rejections).
   - **Key config note**: `group-service/.env` and `location-service/.env` match on `GROUP_TO_LOCATION_GRPC_KEY` and `LOCATION_SERVICE_GRPC_KEY` (both valid, distinct 64-hex). `integration-config/location-integration.env` and `auth-integration.env` share matching `AUTH_SERVICE_SECRET`; `group-service/.env` contains a different unused `AUTH_SERVICE_SECRET` value (do not copy over integration configs). `services/location-service/.env` itself does not set `AUTH_SERVICE_SECRET` (must be supplied from the local integration secret file when starting `370dea6`).
3. **Media Service (`services/media-service/src/grpc/grpc.auth.js`, `Dockerfile`)**:
   - `GROUP_TO_MEDIA_GRPC_KEY` vs `MEDIA_SERVICE_GRPC_KEY` reuse check is strong (case-insensitive `timingSafeEqual`).
   - Minor note: `Dockerfile` runs as `root` (unlike Group's `USER node`) and `COPY . .` copies `tests/` into the image.
4. **Auth Service (`33f08b5` vs local)**:
   - Local `grpc.auth.js` checks `GROUP_TO_AUTH_GRPC_KEY` vs `AUTH_SERVICE_GRPC_KEY`.
   - When merging with `33f08b5`, also check uniqueness against `AUTH_SERVICE_SECRET`.

### C. Proposed Fix for Media Developer — `getGroupMediaCount` Error Swallowing

In [services/media-service/src/services/mediaService.js](file:///c:/Users/madhusuthanan/OneDrive/Desktop/CircleUp-Group-gRPC/services/media-service/src/services/mediaService.js#L254-L273), `getGroupMediaCount` logs Supabase errors (including full stack/details) and silently returns `0` (`return count ?? 0;`). That causes `GetGroupMediaCount` and `GetGroupMediaSummary` to report `0` media items during a database outage instead of returning `INTERNAL`, making groups appear empty and risking bad quota/UI decisions.

**Not modified in this worktree** (preserving Media owner's business logic). Proposed patch for Media owner:

```js
export const getGroupMediaCount = async (groupId) => {
    const { count, error } = await supabase
        .from("media")
        .select("*", { count: "exact", head: true })
        .eq("group_id", groupId);

    if (error) {
        console.error("Supabase Count Query Error:", {
            name: error.name,
            code: error.code,
            status: error.status
        });
        throw new Error(error.message);
    }

    return count ?? 0;
};
```

*(Paired with `mediaServer.js`'s sanitized `INTERNAL` response `"Media operation failed"`, database details will not leak to callers.)*

---

## 6. Cross-Laptop Auth → Group TLS Setup (No Public Exposure, Hostname Verification Intact)

Group TLS certificate verified on 2026-12-24 (`AppData/Local/CircleUp/group-tls/group.crt` + `group.key`):
- `subject=CN=group-service`, `SAN=DNS:localhost, DNS:group-service, IP Address:127.0.0.1`
- Validity: `2026-12-22 05:53:18 GMT` to `2027-03-22 05:53:18 GMT`
- Chain: `openssl verify -CAfile circleup-ca.pem group.crt` → **`OK`**
- Key match: public-key SHA-256 matches `group.key` (**`PUBKEY_MATCH=True`**). No regeneration needed.

To connect Auth Laptop → Group Laptop safely across Tailscale (never via Tailscale Serve, never `0.0.0.0` public exposure, never disabling TLS hostname checks):

> **Runbook status**: Configuration and commands only — no firewall rules changed, no ports published, and no common containers modified. Do **not** reuse the previously exposed legacy `AUTH_SERVICE_GRPC_KEY`; await the fresh coordinated `AUTH_TO_GROUP_GRPC_KEY` from the Auth developer.

1. **Dedicated isolated secret file on each laptop (never commit, never place in repo)**:
   - Store the fresh agreed 64-hex `AUTH_TO_GROUP_GRPC_KEY` outside Git (e.g., `group-auth-isolated.env` with restrictive OS ACLs / `chmod 600`).
   - Omit deprecated `AUTH_SERVICE_GRPC_KEY` completely in the isolated env file so only the canonical `AUTH_TO_GROUP_GRPC_KEY` is loaded.
   - Keep `GROUP_TO_AUTH_GRPC_KEY`, `MEDIA_SERVICE_GRPC_KEY`, `LOCATION_SERVICE_GRPC_KEY`, `GROUP_TO_LOCATION_GRPC_KEY`, and `GROUP_TO_MEDIA_GRPC_KEY` all distinct 64-hex values (never copy `group-service/.env`'s unused `AUTH_SERVICE_SECRET` over Auth–Location integration configs).
   - Required placeholders (Group isolated container):
     ```env
     PORT=3002
     GRPC_HOST=0.0.0.0
     GRPC_PORT=50052
     GRPC_TLS_CERT_PATH=/app/certs/group.crt
     GRPC_TLS_KEY_PATH=/app/certs/group.key
     AUTH_TO_GROUP_GRPC_KEY=<FRESH_COORDINATED_64_HEX_KEY>
     MEDIA_SERVICE_GRPC_KEY=<DISTINCT_64_HEX_KEY>
     LOCATION_SERVICE_GRPC_KEY=<DISTINCT_64_HEX_KEY>
     AUTH_SUPABASE_URL=<AUTH_OR_MOCK_SUPABASE_URL>
     AUTH_SUPABASE_PUBLISHABLE_KEY=<PUBLISHABLE_KEY_OR_MOCK_KEY>
     ```
2. **Restrict network access to the authorized Auth laptop only (approval required before applying)**:
   - **Tailscale ACL**: Permit TCP `<TEST_GRPC_PORT>` (e.g., `50152`, separate from common Group `:50052`) **only** from `<AUTH_TAILSCALE_IP>` to `<GROUP_TAILSCALE_IP>`.
   - **Host firewall (Windows example — do not apply until approved)**:
     ```powershell
     New-NetFirewallRule -DisplayName "CircleUp Isolated Auth-to-Group gRPC" `
       -Direction Inbound -Protocol TCP -LocalPort <TEST_GRPC_PORT> `
       -LocalAddress <GROUP_TAILSCALE_IP> -RemoteAddress <AUTH_TAILSCALE_IP> -Action Allow
     ```
   - Remove the rule immediately after testing (`Remove-NetFirewallRule -DisplayName "CircleUp Isolated Auth-to-Group gRPC"`).
3. **Group laptop — isolated test container only (leave `circleup-team-group-service-1` untouched)**:
   ```powershell
   docker run --rm --name circleup-auth-group-isolated `
     --read-only --tmpfs /tmp --cap-drop ALL --security-opt no-new-privileges:true `
     -p <GROUP_TAILSCALE_IP>:<TEST_GRPC_PORT>:50052 `
     --env-file "<PATH_TO_ISOLATED_ENV_FILE>" `
     -v "C:\Users\madhusuthanan\AppData\Local\CircleUp\group-tls\group.crt:/app/certs/group.crt:ro" `
     -v "C:\Users\madhusuthanan\AppData\Local\CircleUp\group-tls\group.key:/app/certs/group.key:ro" `
     circleup-group-service:grpc-hardened-v2
   ```
4. **Auth laptop**:
   - Mount the shared public `circleup-ca.pem` (fingerprint `EA:6E:76:49:...:A0:F9:CF`) read-only at `/app/certs/circleup-ca.pem`.
   - Map `group-service` to `<GROUP_TAILSCALE_IP>` via Docker `extra_hosts: ["group-service:<GROUP_TAILSCALE_IP>"]` (or `/etc/hosts`) so the TLS target is `group-service:<TEST_GRPC_PORT>`, matching `SAN=DNS:group-service` **with full hostname verification enabled and zero `ssl_target_name_override`**.
   - Provide the matching fresh `AUTH_TO_GROUP_GRPC_KEY` via a local secret file — never commit or send in chat.
   - Send exact metadata `x-service-name: auth-user-service`, `x-service-key: <AUTH_TO_GROUP_GRPC_KEY>`, and `authorization: Bearer <user-jwt>` on all RPCs except `CheckGroupExists`.

---

## 5. Group REST, Migrations (`001`–`014`), Cleanup & Proto Audit Summary

### Canonical Proto Compatibility
- `proto/auth.proto` == `services/auth-user-service/src/proto/auth.proto`: **Exact match**.
- `proto/group.proto` == `services/media-service/src/proto/group.proto`: **Exact match**.
- `proto/group.proto` == `services/location-service/src/proto/group.proto`: **Exact match**.
- `proto/media.proto` == `services/media-service/src/proto/media.proto`: **Exact match**.
- `proto/location.proto` vs `services/location-service/src/proto/location.proto`: **Schema-identical** (mojibake comment fixed in `proto/location.proto`; only trailing newline differs).
- `33f08b5`'s `services/auth-user-service/src/grpc/client/location.proto`: **Wire-compatible subset** for `StopUserLocationSharing` (risk of future drift).

### Group REST Authorization & Incomplete Requirements
- **Verified (`tests/rest-auth.test.mjs`, 5/5 passing)**: All **18** protected routes across `group.routes.js` (10), `groupSettings.routes.js` (3), and `invitation.routes.js` (5) require verified Supabase JWTs (`401` missing/malformed/invalid, `503` Auth outage), derive actor ID exclusively from `req.user.id`, and reject unknown fields on `PATCH /api/groups/:groupId`.
- **Resolved Group findings (2026-12-24, verified in `group-hardening.test.mjs` — 64/64 total tests passing)**:
  - `src/middleware/error.middleware.js` implemented & registered in `app.js` (JSON `400`/`413`/`415`/sanitized `500`).
  - `description` capped at `500` chars across `createGroup` and `updateGroup` (ADR-010).
  - `group.controller.js`, `invitation.controller.js`, and `groupSettings.controller.js` log only `{ name, code }` on `500`s.
  - `invitation.service.js` uses word-bounded `isDuplicatePendingInvitationError` across `constraint`/`message`/`details`.
  - `locationCleanup.js` routes unsupported operations to `review_location_cleanup` (proposed additive migration `015_location_cleanup_review.sql`, ADR-011) with safe fallback if `015` is not installed.
- **Remaining deferred findings (not changed here)**:
  - `group_features` and `group_rules.max_image_bytes` (migration 013) have no REST admin endpoints yet.
  - `getGroupMembers` returns membership rows only (no Auth profile enrichment until `33f08b5` reconciliation).

### Migrations (`001`–`014`) & Repository Consistency
- All table/column/RPC/parameter names match JS repositories and `locationCleanup.js`.
- Minor findings:
  - Migration `006`: `expire_previous_invitation()` omits explicit `REVOKE ALL ON FUNCTION ... FROM PUBLIC, anon, authenticated`.
  - Migration `012` vs `013`: `012` returns `limit_bytes`/`used_bytes` as JSON numbers (safe up to `9007199254740991`) and returns `GROUP_NOT_FOUND` (mapped to `NOT_FOUND` in gRPC); `013` casts limits to `::TEXT`, requires `max_image_bytes >= 1`, and returns `null` (mapped to `PERMISSION_DENIED` in gRPC).
  - Migration `014` + `locationCleanup.js`: `locationCleanup.js` retries unknown `job.operation` values 8× instead of routing to `review`; no outbox retention/pruning or monitoring endpoint exists yet; rejoin-during-RPC race still requires Location membership-generation enforcement before production.
  - **Future Media deletion workflow (design only — `DeleteGroupMedia` stays disconnected)**: Mirror migration 014 with a dedicated `media_cleanup_outbox` table + `AFTER DELETE ON group_service.groups` trigger + separate worker process + idempotent `DeleteGroupMedia` retries + monitoring/retention, tested first against a disposable Supabase DB & bucket (see [docs/MEDIA_FIXTURE_PLAN.md](MEDIA_FIXTURE_PLAN.md)).

## 2026-12-26 Group peer audit

Read-only fetch and isolated source archives, Group HEAD f72e67a, origin/develop 5f688d4. Earlier snapshots remain historical.

| Peer | Remote branch tip | Findings |
|---|---|---|
| Auth | feature/auth-user 51ae4007fd79ad4da7baa34876a3631d6977f84c | Client group.proto matches Group. Its six methods passed loopback TLS with synthetic directional key and mocked user/data. Client supports bounded retries of unavailable/deadline read calls and rejects production hostname override. Auth-local proto preserves both Group profile calls and adds two Media-only methods. |
| Media | feature/media cf02df71af9939bdf83708701021d2e600d01d2f | media.proto matches. Remote group.proto differs and mediaServer still binds insecurely and exposes raw errors. Local hardening tests use existing uncommitted work. Require owner TLS, service-key allowlists, aligned Group proto and actor-bound REST authorization before integration. |
| Location | feature/location 370dea6a92ca215882710b54c8d594b7281d8f1e | Group proto matches. Location proto differs in comment encoding. Reads verify JWT and actor and call Group membership over TLS. StopMemberLocation has only group and user IDs. Owner must coordinate generation-aware cleanup to avoid affecting rejoined members. |

### 21 existing wire contracts

Each row below uses the canonical request and response message names. For Group, Auth and Location the request and response are the method name followed by Request and Response. Media exceptions are explicit. Package, field numbers and canonical files remain unchanged.

| Direction and service | Methods | Enforcement and response |
|---|---|---|
| Auth and Media to circleup.group.v1.GroupService | CheckGroupExists | service-only group UUID, exists boolean |
| Auth, Media and Location to GroupService | CheckMembership | group and actor UUIDs, matching JWT, is_member and role. Only Location path |
| Auth and Media to GroupService | CheckGroupPermission | permission string, OWNER upload/view/delete, MEMBER upload/view, unknown denied |
| Auth and Media to GroupService | GetStorageLimit | membership-scoped storage, decimal strings for byte counts |
| Auth and Media to GroupService | CheckFeatureEnabled, GetGroupRules | member-only migration 013, feature key or full feature map and optional limits |
| Group to circleup.auth.v1.AuthService | GetUserProfile, GetUsersByIds | user_id or 1 to 100 user_ids, profile or profiles. No user token |
| Group to media.MediaService | GetGroupStorageUsage, GetGroupMediaCount, GetGroupMediaSummary | GroupRequest to StorageUsageResponse, GroupMediaCountResponse, GroupMediaSummaryResponse |
| Group to MediaService | GetMemberStorageUsage, GetGroupMedia | MemberStorageRequest to MemberStorageResponse, GroupRequest to GroupMediaResponse |
| Group to MediaService | DeleteGroupMedia, GetGroupProfileMedia | GroupRequest to DeleteGroupMediaResponse or ProfileMediaResponse. Bulk deletion disconnected |
| Group to MediaService | UpdateGroupProfileMedia, DeleteGroupProfileMedia | UpdateGroupProfileMediaRequest or GroupRequest to OperationResponse |
| Group to circleup.location.v1.LocationService | GetGroupLiveLocations, GetGroupPins | group and user UUIDs with bearer, repeated locations or pins |
| Group to LocationService | DeleteGroupLocationData, StopMemberLocation | service-only group UUID, plus user UUID for stop. Success and counters. Existing cleanup ownership unchanged |

All protected Group calls require the JWT subject to equal user_id after service allowlisting. Missing, malformed or duplicate service metadata and invalid JWTs fail UNAUTHENTICATED. Forbidden paths and actor mismatch fail PERMISSION_DENIED. Invalid arguments fail INVALID_ARGUMENT. Membership and permission probes can return false. Rules deny nonmembers. Storage can return NOT_FOUND. Unexpected Group errors use generic INTERNAL. Media outbound clients require caller-side actor authorization and use UUIDs without JWT. They are not permission checks. Auth and Media omit proto defaults. Location includes defaults. Read and mutation clients use trusted CA, hostname verification, distinct keys and no automatic retries. Auth and Media deadlines are 5 seconds, Location defaults to 10 seconds. Cancellation prevents new Group handler work after authentication and suppresses late responses. In-flight database work is not aborted. Shutdown closes cached clients. Remote business semantics, populated responses, network ACLs and deadline recovery under load remain unverified.

### Additional outgoing dependency

Group calls the existing Auth Phase 2 circleup.auth.v1.AuthService/CheckUserStatus for current account access and reconciliation. UserStatusRequest has string user_id field 1. UserStatusResponse has bool exists field 1 and bool active field 2. Both must be true. Authenticate group-service with GROUP_TO_AUTH_GRPC_KEY over verified TLS without a user JWT. Auth must add Group to the existing Media-only method allowlist with its own directional credential and preserve Media access. No credential sharing. Group uses src/grpc/auth-status.proto separately until Auth and canonical definitions can be synchronized. No additional Group methods are justified. See [calling guide](LIVEKIT_INTEGRATION.md).

## Phase 2 verified route inventory

Source paths from src/app.js, src/routes and src/calls/http.js. Implicit HEAD and CORS OPTIONS excluded. The final seven are opt-in.

| Method | Route | Authentication |
|---|---|---|
| GET | / | Public |
| GET | /health | Public |
| POST | /api/groups | JWT |
| GET | /api/groups | JWT |
| GET | /api/groups/:groupId/members | JWT |
| DELETE | /api/groups/:groupId/members/:userId | JWT |
| DELETE | /api/groups/:groupId/leave | JWT |
| POST | /api/groups/:groupId/invitations | JWT |
| GET | /api/groups/:groupId/invitations | JWT |
| GET | /api/groups/:groupId | JWT |
| PATCH | /api/groups/:groupId | JWT |
| DELETE | /api/groups/:groupId | JWT |
| PATCH | /api/groups/:groupId/transfer-ownership | JWT |
| GET | /api/groups/:groupId/storage | JWT |
| PATCH | /api/groups/:groupId/storage | JWT |
| GET | /api/invitations | JWT |
| POST | /api/invitations/join | JWT |
| POST | /api/invitations/:invitationId/accept | JWT |
| POST | /api/invitations/:invitationId/decline | JWT |
| PATCH | /api/invitations/:invitationId/revoke | JWT |
| POST | /api/groups/:groupId/calls | JWT |
| GET | /api/groups/:groupId/calls/active | JWT |
| GET | /api/groups/:groupId/calls/:callId | JWT |
| POST | /api/groups/:groupId/calls/:callId/join | JWT |
| POST | /api/groups/:groupId/calls/:callId/leave | JWT |
| POST | /api/groups/:groupId/calls/:callId/end | JWT |
| POST | /api/webhooks/livekit | LiveKit signature |

The three feature branch tips above remained unchanged at Phase 2 refresh. All 22 paths retained their wire definitions, including the separate status projection. Loopback client tests now verify populated synthetic responses for the 15 original outbound calls, including int64 string precision, and preserve UNAVAILABLE while stripping upstream details. The status projection uses synthetic TLS status responses and no user JWT. Cancellation stops dispatch or late callbacks, without aborting an already submitted SQL request. DeleteGroupMedia remains disconnected. The approved calling policy allows both roles to start, and only the current OWNER to end. See [release gates](GROUP_RELEASE_REVIEW.md).

Final fetch confirmed the same three branch tips. The archived Auth client passed all six methods again. Auth still wraps CheckUserStatus with withMediaServiceAuth. Group keeps its local projection because the root Auth proto still contains only the two profile RPCs.

## Phase 3 peer refresh

Fetch confirmed the full hashes in the Group peer audit above. The Auth-local UserStatusRequest and UserStatusResponse remain compatible with the Group projection, but CheckUserStatus is wrapped with withMediaServiceAuth. The root develop contract has only the two profile RPCs. Preserve distinct Group identity and credentials. No confirmed Group suspension/deletion notification exists. Proposed internal event fields and authorization are in [the integration guide](LIVEKIT_INTEGRATION.md). Require a durable Auth outbox, unique event UUID, monotonic per-user version, UTC timestamp, suspended/deleted state and acknowledgement only after durable deduplication. Reject stale versions, retry transient failures, recheck status before new admission and never grant access from a notification. No new API was added.

Media still binds insecurely and returns internal error messages. The upload controller accepts uploadedBy in the body. Require owner confirmation of JWT-derived identity, TLS, keys, allowlists and canonical Group proto alignment. Location StopMemberLocation still has only group_id and user_id. Require a generation field plus a conditional receiver-side operation and stale-generation test. Keep destructive Media cleanup disconnected.
