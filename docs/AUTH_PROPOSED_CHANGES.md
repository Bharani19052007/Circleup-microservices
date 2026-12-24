# Auth Service Proposed Changes (for `origin/feature/auth-user` @ `33f08b5`)

Status: **PROPOSAL ONLY — Do not merge, overwrite, or deploy from `CircleUp-Group-gRPC`.**
Owner: Auth Service developer.

## Context

`origin/feature/auth-user` (`33f08b5`) already contains:
- Account deletion/suspension/reactivation endpoints and middleware (`authorizeAccountAction.js`, `authorizeAdmin.js`, `utils/errors.js`).
- Last-admin protection migrations (`001_add_profile_suspension_status.sql`, `002_last_admin_protection.sql`).
- Auth → Location gRPC client (`src/grpc/client/location.client.js`, `location.proto`).
- `tests/fault-injection.test.mjs`, `Dockerfile` `HEALTHCHECK`, TLS `test-client.js`.
- Initial TLS + `withGroupServiceAuth` server upgrade.

Keep **all** of those features intact. Port only the targeted hardening items below onto `feature/auth-user`.

## Proposed Patches (Non-Applied)

### 1. `services/auth-user-service/src/grpc/grpc.auth.js`
Add:
- Load-time 64-hex validation for `GROUP_TO_AUTH_GRPC_KEY`.
- Startup reuse rejection comparing `GROUP_TO_AUTH_GRPC_KEY` against both `AUTH_SERVICE_GRPC_KEY` and `AUTH_SERVICE_SECRET` (case-insensitive `timingSafeEqual`).
- Exact metadata matching (remove `.trim()` in `getMetadataValue`).
- Explicit RPC allowlist: `/circleup.auth.v1.AuthService/GetUserProfile`, `/circleup.auth.v1.AuthService/GetUsersByIds` (`PERMISSION_DENIED` otherwise).
- Request validators `validateUserId` (UUID) and `validateUserIds` (array, length 1–100, all UUIDs).
- `try/catch` around `await handler(call, callback)` returning sanitized `INTERNAL` `"Auth operation failed"`.

Reference implementation already tested (9/9 passing): `services/auth-user-service/src/grpc/grpc.auth.js` in `CircleUp-Group-gRPC`.

### 2. `services/auth-user-service/src/grpc/grpc.server.js`
- Wrap `GetUserProfile` with `validateUserId` and `GetUsersByIds` with `validateUserIds`.
- Return a Promise from `startGrpcServer()` resolving on `bindAsync` success and rejecting on error.
- Remove deprecated `grpcServer.start()` call (no-op in `@grpc/grpc-js` 1.14.x).
- Reconcile key filename convention with ops: `33f08b5` defaults to `auth-service.key`; `CircleUp-Group-gRPC/.env.example` lists `auth.key`.

### 3. `services/auth-user-service/src/server.js`
- When `AUTH_GRPC_ENABLED === "true"`, `await startGrpcServer()` **before** `app.listen(...)` and exit with `process.exit(1)` if gRPC bind/config fails (fail-closed startup).
- Keep `dotenv.config({ path: path.resolve(__dirname, "../.env") })` if needed when running outside service root.

### 4. `services/auth-user-service/src/grpc/handlers/auth.handler.js`
- Map `error?.code === "PGRST116"` to `grpc.status.NOT_FOUND` (`"User profile not found"`) and all other errors to `grpc.status.INTERNAL` (`"Failed to retrieve user profile"`).
- Deduplicate `user_ids` case-insensitively before querying Supabase (`[...new Set(userIds.map((id) => id.toLowerCase()))]`).
- Use `grpc.status.*` constants instead of bare integers `3`, `5`, `13`.

### 5. `services/auth-user-service/.dockerignore`
Expand to match Media's hygiene:

```gitignore
node_modules
.env
.env.*
.git
npm-debug.log
certs/
**/*.key
**/*.pem
**/*.crt
**/*.csr
**/*.pfx
**/*.p12
```

### 6. `services/auth-user-service/.env.example`
Combine `33f08b5` vars (`LOCATION_SERVICE_*`, `AUTH_SERVICE_SECRET`, `AUTH_GRPC_ENABLED=false`) with `AUTH_SERVICE_GRPC_KEY=` and aligned `GRPC_TLS_KEY_PATH`.

### 7. Additional Review Items for Auth Developer
- **Tailscale / REST bind (`docker-compose.yml`)**: `33f08b5` changes `127.0.0.1:5001:5001` → `100.89.84.72:5001:5001`. Per project decision #6, retain existing localhost REST bindings and Tailscale configuration; confirm before merging.
- **Committed public certs**: `33f08b5` tracks `services/auth-user-service/certs/auth.crt` and `circleup-ca.pem`; confirm whether runtime mount outside git (like Group/Location) is preferred.
- **Non-canonical `location.proto`**: `src/grpc/client/location.proto` is currently wire-compatible with `proto/location.proto` for `StopUserLocationSharing`; consider referencing `proto/location.proto` or adding a schema sync assertion to tests to prevent drift.
- **Tests**: Add `tests/grpc-auth.test.mjs` alongside `tests/fault-injection.test.mjs`.
- **Gate**: Keep `AUTH_GRPC_ENABLED=false` in shared `docker-compose.yml` until reconciliation, cert mounts, keys, and live Group↔Auth TLS Docker checks pass.
