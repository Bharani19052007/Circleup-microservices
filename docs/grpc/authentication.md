# Service Authentication & Authorization

CircleUp separates **service-to-service authentication**, **method-level authorization**, and **end-user JWT identity**.

---

## 1. Directional Key Contract

Every gRPC call includes two required metadata headers:

- `x-service-name`: Canonical caller service identifier (`auth-user-service`, `group-service`, `media-service`, `location-service`, or optional `api-gateway` on Media).
- `x-service-key`: 64-character hexadecimal secret unique to that caller → callee direction.

Generate new random keys when rotating or provisioning a fresh environment (never store real keys in `.env.example` or git):

```bash
node -e "console.log(require('node:crypto').randomBytes(32).toString('hex'))"
```

All directional keys must be distinct across directions. Every server and client invokes `assertDistinctServiceKeys` to fail closed if two configured keys collide.

---

## 2. Environment Variable Reference (All Services)

### Auth & User Service ([`.env.example`](../../services/auth-user-service/.env.example))
- `AUTH_GRPC_ENABLED`, `GRPC_HOST`, `GRPC_PORT`, `GRPC_TLS_CERT_PATH`, `GRPC_TLS_KEY_PATH`
- `GROUP_TO_AUTH_GRPC_KEY` *(incoming from `group-service`)*
- `MEDIA_TO_AUTH_GRPC_KEY` *(incoming from `media-service`)*
- `LOCATION_SERVICE_HOST`, `LOCATION_SERVICE_PORT`, `LOCATION_SERVICE_CA_PATH`, `LOCATION_SERVICE_DEADLINE_MS`, `AUTH_SERVICE_SECRET` *(outgoing to `location-service`)*
- `GROUP_SERVICE_HOST`, `GROUP_SERVICE_PORT`, `GROUP_SERVICE_CA_PATH`, `GROUP_SERVICE_DEADLINE_MS`, `AUTH_TO_GROUP_GRPC_KEY` *(outgoing to `group-service`)*

### Group Service ([`.env.example`](../../services/group-service/.env.example))
- `GRPC_HOST`, `GRPC_PORT`, `GRPC_TLS_CERT_PATH`, `GRPC_TLS_KEY_PATH`
- `MEDIA_SERVICE_GRPC_KEY` *(incoming from `media-service`)*
- `LOCATION_SERVICE_GRPC_KEY` *(incoming from `location-service`)*
- `AUTH_TO_GROUP_GRPC_KEY` *(incoming from `auth-user-service`)*
- `AUTH_GRPC_HOST`, `AUTH_GRPC_PORT`, `AUTH_GRPC_CA_PATH`, `AUTH_GRPC_TIMEOUT_MS`, `GROUP_TO_AUTH_GRPC_KEY` *(outgoing to `auth-user-service`)*
- `LOCATION_GRPC_HOST`, `LOCATION_GRPC_PORT`, `LOCATION_GRPC_CA_PATH`, `LOCATION_GRPC_TIMEOUT_MS`, `GROUP_TO_LOCATION_GRPC_KEY` *(outgoing to `location-service`)*
- `MEDIA_GRPC_HOST`, `MEDIA_GRPC_PORT`, `MEDIA_GRPC_CA_PATH`, `MEDIA_GRPC_TIMEOUT_MS`, `GROUP_TO_MEDIA_GRPC_KEY` *(outgoing to `media-service`)*

### Location Service ([`.env.example`](../../services/location-service/.env.example))
- `SUPABASE_URL`, `SUPABASE_KEY` *(note: `src/config/supabase.js` reads `SUPABASE_KEY`, not `SUPABASE_SERVICE_ROLE_KEY`)*, `SUPABASE_SCHEMA`
- `LOCATION_GRPC_ENABLED`, `LOCATION_GRPC_HOST`, `LOCATION_GRPC_PORT`, `LOCATION_GRPC_CERT_PATH`, `LOCATION_GRPC_KEY_PATH`
- `AUTH_SERVICE_SECRET` *(incoming from `auth-user-service`)*
- `GROUP_TO_LOCATION_GRPC_KEY` *(incoming from `group-service`)*
- `GRPC_SERVICE_NAME=location-service`, `GROUP_GRPC_HOST`, `GROUP_GRPC_PORT`, `GROUP_GRPC_TLS_ENABLED=true`, `GROUP_GRPC_CA_PATH`, `GROUP_GRPC_TIMEOUT_MS`, `LOCATION_SERVICE_GRPC_KEY` *(outgoing to `group-service`)*

### Media Service ([`.env.example`](../../services/media-service/.env.example))
- `MEDIA_GRPC_ENABLED`, `GRPC_HOST`, `GRPC_PORT`, `GRPC_TLS_ENABLED=true`, `GRPC_TLS_CERT_PATH`, `GRPC_TLS_KEY_PATH`
- `GROUP_TO_MEDIA_GRPC_KEY` *(incoming from `group-service`)*, `GATEWAY_TO_MEDIA_GRPC_KEY` *(optional incoming from `api-gateway`)*
- `GROUP_GRPC_HOST`, `GROUP_GRPC_PORT`, `GROUP_GRPC_TLS_ENABLED=true`, `GROUP_GRPC_CA_PATH`, `GROUP_GRPC_TIMEOUT_MS`, `GRPC_DEADLINE_MS`, `MEDIA_SERVICE_GRPC_KEY` *(outgoing to `group-service`)*
- `AUTH_GRPC_HOST`, `AUTH_GRPC_PORT`, `AUTH_GRPC_TLS_ENABLED=true`, `AUTH_GRPC_CA_PATH`, `AUTH_GRPC_TIMEOUT_MS`, `MEDIA_TO_AUTH_GRPC_KEY` *(outgoing to `auth-user-service`)*

---

## 3. User Context Forwarding (`authorization`)

User-scoped Group and Location read RPCs require:
1. Metadata header `authorization: Bearer <supabase-access-token>`.
2. Server-side validation of the JWT via Supabase Auth (`getUser(token)`).
3. Exact equality check (`normalizeUuid(jwtUser.id) === normalizeUuid(request.user_id)`), returning `PERMISSION_DENIED` on impersonation attempts.
