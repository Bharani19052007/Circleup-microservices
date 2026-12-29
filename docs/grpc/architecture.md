# CircleUp gRPC Architecture

CircleUp uses Node.js (ES modules) microservices that expose Express REST APIs for external clients and mutual internal-network **gRPC over TLS** (`@grpc/grpc-js`, `@grpc/proto-loader`) on the shared Docker bridge network `circleup-network`.

---

## 1. Service Overview & Ports

| Service | Container DNS | REST Port | gRPC Port | Protobuf Package | Purpose |
|---|---|---:|---:|---|---|
| **Auth & User Service** | `auth-user-service` | `5001` | `50051` | `circleup.auth.v1` | Authentication, Supabase `profiles`, account suspension/deletion, user lookup RPCs |
| **Group Service** | `group-service` | `3002` | `50052` | `circleup.group.v1` | Groups, memberships, invitations, permissions, storage quotas, cleanup outbox |
| **Location Service** | `location-service` | `5000` | `50053` | `circleup.location.v1` | Live location sharing sessions, location pins, group & account cleanup RPCs |
| **Media Service** | `media-service` | `5004` | `50054` | `circleup.media.v1` | Image upload, thumbnails, Supabase Storage media records, group media summaries |

Internal gRPC ports (`50051`–`50054`) are exposed only on `circleup-network` and are not published on host interfaces in `docker-compose.yml`.

---

## 2. Communication Flow & Business Dependencies

```text
  auth-user-service (50051) <──── Group/Media RPCs ────+
         │                                             │
         ├── StopUserLocationSharing ──▶ location-service (50053)
         │                                  ▲          │
         └── CheckMembership/etc ──▶ group-service (50052) ◀── CheckMembership
                                         │
                                         └── DeleteGroupMedia / summaries ──▶ media-service (50054)
                                                                                 │
                                                                                 └── GetStorageLimit / CheckUserStatus ──▶ (Group & Auth)
```

### Key Architectural Flows
1. **Account Suspension / Deletion (`Auth -> Location`)**:
   - Triggered by `DELETE /api/auth/account(/:userId)` or `PATCH /api/auth/account(/:userId)/suspend`.
   - Auth validates caller authorization and last-admin protection first, then calls `LocationService.StopUserLocationSharing` (`scope: ALL_SESSIONS`, `reason: ACCOUNT_DELETION` or `ACCOUNT_SUSPENSION`) with bounded retries before updating Supabase Auth/DB.
   - Normal REST `POST /api/auth/logout` deliberately does **not** invoke `StopUserLocationSharing`.
2. **Location HTTP Authorization & Group Cleanup (`Location <-> Group`)**:
   - Location REST middleware (`authorizeGroupMember`) and gRPC read handlers (`GetGroupLiveLocations`, `GetGroupPins`) call `GroupService.CheckMembership` forwarding the caller's Bearer JWT.
   - Group's background worker (`src/workers/locationCleanup.js`) drains `group_service.location_cleanup_outbox` and calls `LocationService.StopMemberLocation` / `LocationService.DeleteGroupLocationData`.
3. **User & Group Validation (`Group <-> Auth`, `Media -> Auth/Group`, `Group -> Media`)**:
   - Auth exports `GetUserProfile` and `GetUsersByIds` (`MAX_BATCH_SIZE = 100`) exclusively to `group-service`, and `GetUserDetails` / `CheckUserStatus` exclusively to `media-service`.
   - Group exposes all 6 `GroupService` RPCs to `media-service` and `auth-user-service`.
   - Media exposes all 9 `MediaService` RPCs to `group-service` (and read-only subset optionally to `api-gateway`).

---

## 3. Shared Cross-Cutting Standards

- **Fail-Closed Startup**: Every gRPC server validates `PORT`, required 64-hex directional keys, key uniqueness, and readable TLS certificate/key paths before binding.
- **One-Way TLS + Server Identity**: Servers bind `0.0.0.0:<port>` with leaf certificates containing SAN `DNS:<service-name>`. Outgoing clients verify servers against the shared `CircleUp Development Root CA` (`circleup-ca.pem`) with hostname verification enabled.
- **Request-ID Correlation**: Express `requestId` middleware and gRPC wrappers propagate `x-request-id` metadata and emit structured JSON logs containing `service`, `requestId`, caller/target service, `rpcMethod`, `grpcStatus`, and `responseTimeMs`.
- **Graceful Shutdown**: `SIGINT`/`SIGTERM` triggers close of HTTP servers (`closeAllConnections` timeout fallback), `tryShutdown` (`forceShutdown` fallback) on gRPC servers, and closing of cached outgoing gRPC client channels.
