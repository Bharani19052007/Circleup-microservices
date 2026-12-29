# Group gRPC integration

See [AGENTS.md](AGENTS.md), [services/group-service/AGENTS.md](services/group-service/AGENTS.md), and the detailed records in [docs/PROJECT_STATUS.md](docs/PROJECT_STATUS.md), [docs/INTEGRATION.md](docs/INTEGRATION.md), [docs/REQUIREMENTS.md](docs/REQUIREMENTS.md), [docs/TASKS.md](docs/TASKS.md), and [docs/DECISIONS.md](docs/DECISIONS.md).

Apply to a new branch from develop at b7fe882. The Group Dockerfile already copies proto/.
Keep the old Media client edits in their existing worktree for comparison.

## Local contract check

Install dependencies using npm ci in services/group-service, services/media-service, and services/auth-user-service.
From the repository root run:
- `node --test services/group-service/tests/grpc-contract.test.mjs` (34/34 passing — Group-independent)
- `node --test services/group-service/tests/grpc-keys.test.mjs` (4/4 passing)
- `node --test services/group-service/tests/rest-auth.test.mjs` (5/5 passing)
- `node --test services/group-service/tests/group-hardening.test.mjs` (4/4 passing)
- `node --test services/group-service/tests/media-client-integration.test.mjs` (5/5 passing — cross-service Media-client suite, excluded from Group-only PR)
- `node --test services/media-service/tests/grpc-auth.test.mjs` (8/8 passing)
- `node --test services/auth-user-service/tests/grpc-auth.test.mjs` (9/9 passing)

See [docs/GROUP_SERVICE_REPORT.md](docs/GROUP_SERVICE_REPORT.md) for the complete readiness report, inventories, commit plan, and PR description.
Use Node 22.20+ and OpenSSL 3 on PATH or set OPENSSL_EXE to its full path.
On Windows with Git OpenSSL (`C:\Program Files\Git\usr\bin\openssl.exe`), run outside
the restricted sandbox if MSYS2 fails to initialize named objects.
The tests generate temporary localhost certificates and use local servers, fake keys,
simulated Supabase reads and simulated outbound peers. They never send real deletes.
Keep the Auth and Media proto copies in proto/ aligned with their owning services.
Media's copy of group.proto follows proto/group.proto. The contract test checks all three copies.

## Incoming calls

- Both rules methods use migration 013's get_group_rules(p_group_id, p_actor_id)
  in the configured Group schema. No new table is needed. An absent membership
  returns permission denied. Feature names use uppercase letters, digits and
  underscores. The client may send lowercase names. Missing flags return false.
  Unset byte limits remain absent. A zero quota remains zero.
  Media upload enforcement is a separate change.
- Media needs GROUP_GRPC_HOST=group-service, GROUP_GRPC_PORT=50052, the trusted
  circleup-ca.pem in /app/certs (or GROUP_GRPC_CA_PATH) and MEDIA_SERVICE_GRPC_KEY
  matching Group's inbound key. Remove reliance on MEDIA_SERVICE_TOKEN. Never commit credentials.
- Media helpers use checkGroupExists(groupId) for service-only requests. All other
  helpers require a verified actor and access token. Use checkMembership(groupId,
  userId, token), checkGroupPermission(groupId, userId, permission, token),
  getStorageLimit(groupId, userId, token), checkFeatureEnabled(groupId, feature,
  userId, token) and getGroupRules(groupId, userId, token). Derive userId from the
  verified token. The REST routes still need to call these helpers. Authorize against
  the stored group for downloads/deletes and check permissions before storage operations.
- Location retains only CheckMembership via LOCATION_SERVICE_GRPC_KEY.
- Auth inbound access is implemented behind optional AUTH_SERVICE_GRPC_KEY (must be a
  distinct 64-hex key; rejected if reused across Media, Location, or outbound GROUP_TO_*
  keys). Auth Service is allowlisted for the six GroupService RPCs and still requires
  a verified user JWT matching request.user_id on all RPCs except CheckGroupExists.

## Outbound calls

The new Group clients are opt-in modules. Existing REST routes and cleanup jobs stay
unchanged. Do not enable the plaintext Auth server for these clients.

- Auth defaults to auth-user-service port 50051. Set GROUP_TO_AUTH_GRPC_KEY.
  Auth's gRPC server now enforces TLS (GRPC_TLS_CERT_PATH, GRPC_TLS_KEY_PATH),
  x-service-name=group-service, x-service-key=GROUP_TO_AUTH_GRPC_KEY (distinct from
  AUTH_SERVICE_GRPC_KEY when set), an explicit 2-RPC allowlist, UUID and batch-size
  (1-100) validation, sanitized INTERNAL errors (mapping PGRST116 to NOT_FOUND),
  duplicate user_ids deduplication, and fail-closed startup when AUTH_GRPC_ENABLED=true.
  Keep AUTH_GRPC_ENABLED=false in docker-compose.yml until reconciled with
  `origin/feature/auth-user` (`33f08b5` — see `docs/INTEGRATION.md`), TLS certs are
  mounted at /app/certs, keys are configured, and Docker end-to-end checks pass. Note
  that services/auth-user-service/src/grpc/client/test-client.js is a legacy plaintext
  manual script in this worktree (updated to TLS in `33f08b5`).
- Media defaults to media-service port 50054. Set GROUP_TO_MEDIA_GRPC_KEY.
  Media's gRPC server now enforces TLS (GRPC_TLS_CERT_PATH, GRPC_TLS_KEY_PATH),
  x-service-name=group-service, x-service-key=GROUP_TO_MEDIA_GRPC_KEY (distinct from
  MEDIA_SERVICE_GRPC_KEY), an explicit 9-RPC allowlist, UUID validation, sanitized
  INTERNAL errors, and fail-closed startup in server.js. Rebuilt as separate image
  `circleup-media-service:grpc-tls-v3` (`bc88a58224b5`) and verified 22/22 in an
  isolated Docker network against live Supabase for empty-UUID reads and negative
  TLS/auth/UUID/unknown-RPC checks. Populated UUID-row reads (all 10 existing rows
  are non-UUID strings; `group_profile_media` has 0 rows) and live mutation RPCs
  against disposable data remain pending.
- Each peer needs its own dedicated 64-hex-character key distinct from inbound and
  Location credentials. The corresponding server must validate x-service-name
  group-service, x-service-key and its RPC allowlist. Coordinate the environment
  variable names with the peer owners. No user token is sent to these service RPCs.
- Optional AUTH_GRPC_HOST, AUTH_GRPC_PORT, AUTH_GRPC_CA_PATH and corresponding
  MEDIA_GRPC_* variables override the defaults. Both trust /app/certs/circleup-ca.pem.
  Require TLS with a matching hostname on each server. Keep gRPC off Tailscale Serve.
- After server upgrades, test GetUserProfile and GetGroupMediaSummary with test IDs
  in Docker, then verify invalid service keys are denied. Check identity and membership
  before exposing any data through REST. Return only necessary public profile fields.
  Keep DeleteGroupMedia disconnected until a durable authorized cleanup workflow
  has been agreed and tested against disposable data.
