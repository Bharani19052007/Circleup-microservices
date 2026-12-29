# CircleUp gRPC Security Audit Report

**Scope**: All four Node.js microservices (`auth-user-service`, `group-service`, `media-service`, `location-service`), shared `.proto` contracts, Dockerfiles, and `docker-compose.yml`.

---

## 1. Executive Summary

All production runtime gRPC servers and clients now enforce TLS transport, directional 64-character hexadecimal keys verified via `crypto.timingSafeEqual`, explicit per-caller RPC allowlists, UUID/batch validation, bounded deadlines and retries, request-ID logging without secret leakage, sanitized gRPC error responses, and graceful shutdown.

---

## 2. Verification Matrix

| Security Control | Auth (`50051`) | Group (`50052`) | Location (`50053`) | Media (`50054`) |
|---|---|---|---|---|
| **Mandatory TLS (`createSsl`)** | Yes (`auth.crt`, `auth-service.key`) | Yes (`group.crt`, `group.key`) | Yes (`location.crt`, `location.key`) | Yes (`media.crt`, `media.key`, `createInsecure()` removed) |
| **CA Chain Verification** | Outgoing clients verify PEM header & Root CA | Outgoing clients verify PEM header & Root CA | Outgoing client verifies PEM header & Root CA | Outgoing clients verify PEM header & Root CA |
| **SAN Enforcement** | Strict outside `development`/`test` | Strict outside `development`/`test` | Strict outside `development`/`test` | Strict outside `development`/`test` |
| **64-Hex Timing-Safe Key Check** | Yes | Yes | Yes | Yes |
| **Distinct Directional Keys** | Enforced at startup & client metadata build | Enforced at startup & client metadata build | Enforced at startup & client metadata build | Enforced at startup & client metadata build |
| **Explicit RPC Allowlist** | `withGroupServiceAuth`, `withMediaServiceAuth` | `SERVICE_ALLOWLISTS` map per caller | Dedicated auth vs group service checks per handler | `SERVICE_ALLOWLISTS` (`group-service`, `api-gateway`) |
| **User JWT Verification & Match** | Rest API / Auth layer (`supabase.auth.getUser`) | `supabaseAuth.auth.getUser(token)` + `request.user_id === identity.userId` | `supabase.auth.getUser(token)` + `user_id` match + `CheckMembership` | Forwarded to Group on user-scoped calls |
| **UUID & Batch Validation** | `isValidUuid`, `MAX_BATCH_SIZE = 100` pre-dedup | `validateUUID` + `MAX_BATCH_SIZE = 100` in Auth client | `isValidUuid` on all handlers & client calls | `requireUuid` on all 9 RPC handlers & client calls |
| **Bounded Deadlines & Retries** | `500–30000ms`, max 3 attempts, `UNAVAILABLE`/`DEADLINE_EXCEEDED` only | Same bounds | Same bounds | Same bounds |
| **Sanitized gRPC Errors** | Safe codes + generic `INTERNAL` message | `allowedCodes` filter + generic `INTERNAL` message | Generic `INTERNAL` message on failures | Maps `INVALID_ARGUMENT`/`NOT_FOUND` + generic `INTERNAL` |
| **Fail-Closed Startup** | Rejects invalid/missing keys or certs | Rejects missing/invalid/duplicate keys or certs | Rejects missing/invalid/duplicate keys or certs | Rejects `GRPC_TLS_ENABLED=false`, invalid keys, missing certs |
| **Graceful Shutdown** | Closes REST, gRPC, Location & Group clients | Closes REST, gRPC, Auth, Media & Location clients | Closes REST, gRPC, Group client | Closes REST, gRPC, Group & Auth clients |

---

## 3. Audit Findings & Remediations Applied

### Finding 1 — Media Server Plaintext gRPC & Missing Auth (`CRITICAL`, Resolved)
- **Previous state**: `services/media-service/src/grpc/mediaServer.js` bound with `grpc.ServerCredentials.createInsecure()`, accepted unauthenticated callers on all 9 RPCs, omitted UUID validation, and returned raw `error.message`.
- **Remediation**: Rewrote `mediaServer.js` to mandate TLS (`GRPC_TLS_ENABLED !== "false"`), added `src/grpc/grpc.auth.js` requiring `GROUP_TO_MEDIA_GRPC_KEY` (and optional `GATEWAY_TO_MEDIA_GRPC_KEY` for read-only gateway calls), enforced UUID validation (`INVALID_ARGUMENT`), sanitized errors, and wired graceful shutdown.

### Finding 2 — Media → Group Client Protocol & Auth Mismatch (`HIGH`, Resolved)
- **Previous state**: `services/media-service/src/proto/group.proto` had an outdated `StorageLimitResponse` (`storage_limit_bytes`) and omitted `user_id`; `groupClient.js` sent `x-service-token` instead of `x-service-name` + `x-service-key` + Bearer JWT, and omitted deadlines.
- **Remediation**: Synced `services/media-service/src/proto/group.proto` with canonical `proto/group.proto`, updated `groupClient.js` and `services/media-service/src/services/groupService.js` to match `circleup.group.v1.GroupService`, enforce deadlines, bounded retries, CA verification, and user JWT forwarding.

### Finding 3 — Group Server Missing `auth-user-service` Authorization (`HIGH`, Resolved)
- **Previous state**: `services/group-service/src/grpc/grpc.auth.js` accepted `media-service` and `location-service` only, rejecting `auth-user-service` calls (`AUTH_TO_GROUP_GRPC_KEY`) even though Auth already implemented `group.client.js`.
- **Remediation**: Added `AUTH_TO_GROUP_GRPC_KEY` validation and explicit `auth-user-service` allowlist in `grpc.auth.js`. Tightened `validateGroupAuthConfig` so `MEDIA_SERVICE_GRPC_KEY`, `LOCATION_SERVICE_GRPC_KEY`, and `AUTH_TO_GROUP_GRPC_KEY` are all mandatory 64-hex distinct keys.

### Finding 4 — Location Server Half-Open Auth Check (`MEDIUM`, Resolved)
- **Previous state**: `services/location-service/src/grpc/location.server.js` checked `!AUTH_SERVICE_SECRET && !GROUP_TO_LOCATION_GRPC_KEY` and compared keys as UTF-8 strings instead of 64-hex keys, allowing startup without `AUTH_SERVICE_SECRET` (breaking `StopUserLocationSharing` at runtime).
- **Remediation**: Tightened `validateLocationGrpcConfig` to require valid, distinct 64-hex keys for both `AUTH_SERVICE_SECRET` and `GROUP_TO_LOCATION_GRPC_KEY`, verified with `Buffer.from(key, "hex")` + `timingSafeEqual`.

### Finding 5 — Missing Cross-Service Request ID Correlation & Host Port Exposure (`MEDIUM`, Resolved)
- **Previous state**: `auth-user-service/src/server.js`, `media-service`, and `location-service` lacked HTTP/gRPC graceful shutdown of client channels or gRPC `x-request-id` correlation logs; `docker-compose.yml` bound internal gRPC ports `50052` and `50054` to localhost unnecessarily.
- **Remediation**: Added HTTP `requestId` middleware and structured JSON gRPC logs across all 4 services, forwarded `x-request-id` across clients, updated `locationCleanup.js` shutdown to call `closeLocationClient()`, and removed host bindings for `50052`/`50054` in `docker-compose.yml`.

---

## 4. Remaining Risks & Non-Code Blockers

1. **Missing Leaf Certificates on Disk**: Only `services/auth-user-service/certs/auth.crt` + `auth-service.key` + `circleup-ca.pem` and `services/media-service/certs/circleup-ca.pem` exist locally. Group (`group.crt`, `group.key`), Media (`media.crt`, `media.key`), and Location (`location.crt`, `location.key`) certs must be provisioned before `docker compose up` can start those gRPC servers.
2. **Location `.env` Missing `AUTH_SERVICE_SECRET`**: `services/location-service/.env` currently defines `GROUP_TO_LOCATION_GRPC_KEY` and `LOCATION_SERVICE_GRPC_KEY` without `AUTH_SERVICE_SECRET`. Location's gRPC server will fail closed at startup until `AUTH_SERVICE_SECRET` is configured to match Auth's key.
3. **Legacy Test Fixture (`createInsecure`)**: `services/location-service/tests/mock.group.server.js` still uses `createInsecure()` on `127.0.0.1:50052` as a legacy standalone dev script (outside `src/`); all automated TLS tests use `tests/grpc-integration.test.mjs`.
4. **Live Container & DB Verification Pending**: Docker daemon was unavailable during local validation, so all cross-service tests ran over real local TLS sockets using ephemeral CAs/certs and mocked Supabase clients rather than live containers + cloud test databases.
