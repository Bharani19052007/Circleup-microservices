# services/group-service/AGENTS.md

Group Service-specific rules complementing root [AGENTS.md](../../AGENTS.md).

## Ownership & Scope

- **REST port**: `3002` (health: `GET /health`).
- **gRPC port**: `50052` (TLS, service `circleup.group.v1.GroupService`).
- **Database schema**: `group_service` (Supabase). Key migrations: `012_group_storage.sql`, `013_group_features_and_rules.sql`, `014_location_cleanup_outbox.sql`.
- **Canonical proto**: `proto/group.proto` (keep `services/media-service/src/proto/group.proto` and `services/location-service/src/proto/group.proto` identical).

## Inbound gRPC Rules (`src/grpc/grpc.auth.js`, `group.grpc.controller.js`)

- `MEDIA_SERVICE_GRPC_KEY` (required, 64-hex): `media-service` caller.
- `LOCATION_SERVICE_GRPC_KEY` (optional, 64-hex): `location-service` caller; **restricted to `CheckMembership` only**.
- `AUTH_TO_GROUP_GRPC_KEY` (optional, 64-hex; distinct from `GROUP_TO_AUTH_GRPC_KEY`): `auth-user-service` caller, allowlisted for the 6 `GroupService` RPCs. Legacy `AUTH_SERVICE_GRPC_KEY` is accepted only as a deprecated backward-compatibility alias representing the same logical credential; conflicting values fail closed at startup. **Do not reuse the previously exposed legacy `AUTH_SERVICE_GRPC_KEY` for new isolated Auth integration** — await the fresh coordinated `AUTH_TO_GROUP_GRPC_KEY` from the Auth owner.
- All RPCs except `CheckGroupExists` require a verified Supabase user JWT (`authorization: Bearer <token>`) matching `request.user_id`.
- `CheckFeatureEnabled` and `GetGroupRules` call migration 013 RPC `get_group_rules(p_group_id, p_actor_id)`:
  - Absent membership returns `PERMISSION_DENIED`.
  - Feature keys match `^[A-Z][A-Z0-9_]{0,63}$` (client may pass lowercase; missing flags return `false`).
  - Unset byte limits stay omitted; `0` quota remains `"0"`; `bigint` values are transmitted as strings (`longs: String`, `defaults: false`).

## Directional Key Validation (`src/grpc/grpc.keys.js`)

Shared constant-time 64-hex and cross-direction uniqueness helper enforcing distinctness across all 6 logical credentials (`MEDIA_SERVICE_GRPC_KEY`, `LOCATION_SERVICE_GRPC_KEY`, `AUTH_TO_GROUP_GRPC_KEY` [deprecated alias `AUTH_SERVICE_GRPC_KEY`], `GROUP_TO_LOCATION_GRPC_KEY`, `GROUP_TO_AUTH_GRPC_KEY`, `GROUP_TO_MEDIA_GRPC_KEY`):
- `src/grpc/grpc.auth.js` validates `MEDIA_SERVICE_GRPC_KEY` (required), `LOCATION_SERVICE_GRPC_KEY` (optional), and `AUTH_TO_GROUP_GRPC_KEY` (optional, via `resolveAuthToGroupKey`) at startup, emitting a safe deprecation warning if only `AUTH_SERVICE_GRPC_KEY` is configured and rejecting conflicts if both are set.
- `src/grpc/peer.client.js` and `src/grpc/location.client.js` validate outbound keys on every call; `location.client.js` also rejects JWTs containing whitespace or commas.
- `src/workers/locationCleanup.js` validates `GROUP_TO_LOCATION_GRPC_KEY` at startup.

Do **not** rotate any existing shared keys without coordinating with all affected service owners.

## Outbound gRPC Clients

- **Location** (`src/grpc/location.client.js`, `src/grpc/location.config.js`): Active; used by `src/workers/locationCleanup.js` (outbox pattern, migration 014).
- **Auth** (`src/grpc/auth.client.js` via `src/grpc/peer.client.js`): Opt-in module only; defaults to `auth-user-service:50051`, uses `GROUP_TO_AUTH_GRPC_KEY`, `defaults: false`, 5s deadline, `grpc.enable_retries: 0`.
- **Media** (`src/grpc/media.client.js` via `src/grpc/peer.client.js`): Opt-in module only; defaults to `media-service:50054`, uses `GROUP_TO_MEDIA_GRPC_KEY`, `defaults: false`, 5s deadline, `grpc.enable_retries: 0`.
  - Keep `deleteGroupMedia` disconnected until a durable authorized cleanup workflow is agreed and tested against disposable data.
  - Because `peer.client.js` uses `defaults: false`, consumers must handle omitted proto3 default values (`0`, `""`, `[]` as `undefined`).

## Group Service Verification

- Group-only gRPC contract test: `node --test services/group-service/tests/grpc-contract.test.mjs` (34/34 passing standalone on `origin/develop`).
- Key validation regression test: `node --test services/group-service/tests/grpc-keys.test.mjs` (5/5 passing; includes `AUTH_TO_GROUP_GRPC_KEY` alias/conflict cases).
- REST auth & JWT test: `node --test services/group-service/tests/rest-auth.test.mjs` (5/5 passing; all 18 protected endpoints verified).
- Hardening regression test: `node --test services/group-service/tests/group-hardening.test.mjs` (4/4 passing).
- Cross-service Media-client integration test (kept separate from Group-only commits): `node --test services/group-service/tests/media-client-integration.test.mjs` (5/5 passing).
- Isolated Docker image: `circleup-group-service:grpc-hardened-v2` (`e437f34bb565`), non-root `node`, zero secrets inside (prior `grpc-hardened-v1` preserved).
- Dockerfile (`services/group-service/Dockerfile`) builds from repo root context (copies `proto/`), runs as `USER node`.
- Never alter `circleup-team-group-service-1` or `circleup-team-location-cleanup-worker-1` without approval.
