# Requirements — CircleUp Group gRPC Integration

## Functional Requirements

1. **Group Service inbound RPCs (`circleup.group.v1.GroupService`)**
   - `CheckGroupExists` (service-only)
   - `CheckMembership` (verified user JWT matching `user_id`; sole RPC allowed for `location-service`)
   - `CheckGroupPermission` (verified user JWT matching `user_id`)
   - `GetStorageLimit` (verified user JWT matching `user_id`)
   - `CheckFeatureEnabled` (verified user JWT matching `user_id`; backed by migration 013 `get_group_rules`)
   - `GetGroupRules` (verified user JWT matching `user_id`; backed by migration 013 `get_group_rules`, preserves absent limits and zero quota as `"0"`)
2. **Group Service outbound RPCs**
   - Auth (`circleup.auth.v1.AuthService`): `GetUserProfile`, `GetUsersByIds` (opt-in client; do not expose non-public profile fields over REST without authorization).
   - Media (`media.MediaService`): 6 read-only RPCs (`GetGroupStorageUsage`, `GetGroupMediaCount`, `GetGroupMediaSummary`, `GetMemberStorageUsage`, `GetGroupMedia`, `GetGroupProfileMedia`) and 3 mutation RPCs (`DeleteGroupMedia`, `UpdateGroupProfileMedia`, `DeleteGroupProfileMedia`; keep `DeleteGroupMedia` disconnected until durable cleanup workflow is approved).
   - Location (`circleup.location.v1.LocationService`): `GetGroupLiveLocations`, `GetGroupPins`, `DeleteGroupLocationData`, `StopMemberLocation` (active cleanup worker via migration 014 outbox).
3. **Proto alignment**
   - Service-local `.proto` copies must stay byte-identical (modulo CRLF/LF) to canonical files under `proto/`.
4. **Media REST authorization (separate pending change)**
   - Authenticate users via verified Supabase JWT, derive `userId` from token (never trust `req.body.uploadedBy`), enforce Group permissions/rules before storage operations, and authorize downloads/deletes against the stored group.

## Security & Operational Requirements

1. **TLS everywhere**: One-way TLS with shared Root CA (`circleup-ca.pem`) and matching DNS SAN hostnames. No plaintext gRPC enabled for peer clients.
2. **Directional key separation**: Distinct 64-character hex key per service pair and direction:
   - `MEDIA_SERVICE_GRPC_KEY` (Media → Group)
   - `LOCATION_SERVICE_GRPC_KEY` (Location → Group)
   - `AUTH_SERVICE_GRPC_KEY` (Auth → Group)
   - `GROUP_TO_LOCATION_GRPC_KEY` (Group → Location)
   - `GROUP_TO_AUTH_GRPC_KEY` (Group → Auth)
   - `GROUP_TO_MEDIA_GRPC_KEY` (Group → Media)
   - `AUTH_SERVICE_SECRET` (Auth → Location, introduced in `33f08b5`)
3. **Strict metadata & RPC enforcement**: Exact single `x-service-name` and `x-service-key` headers, `timingSafeEqual` hex comparison, explicit RPC allowlists, UUID validation on all IDs, bounded batch size (1–100) for `GetUsersByIds`, and generic sanitized `INTERNAL` error responses.
4. **Secrets & container hygiene**: Never commit `.env` files or private keys; exclude `.env*`, `certs/`, and key/cert extensions in `.dockerignore`; bind gRPC off Tailscale Serve; prefer non-root container users.
5. **Safe testing**: Never delete/mutate shared DB rows during integration tests. Use disposable fixtures or mocked servers for mutation RPCs. Distinguish automated loopback TLS tests from live Docker/Supabase checks.
6. **Fail-closed startup**: gRPC servers must finish binding TLS + validating keys before the HTTP server reports ready, exiting non-zero on startup failure (when enabled).

## Approval-Gated Operations

- Replacing or restarting running common Docker containers.
- Rotating existing shared directional service keys.
- Seeding/deleting rows in shared Supabase databases.
- Enabling `AUTH_GRPC_ENABLED=true` in `docker-compose.yml`.
- Merging/reconciling `origin/feature/auth-user` (`33f08b5`) or committing/pushing/deploying any branch.
- Connecting `DeleteGroupMedia` to Group deletion flows.
