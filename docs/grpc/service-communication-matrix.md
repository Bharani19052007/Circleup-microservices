# Service Communication Matrix

This matrix documents every sanctioned service-to-service gRPC edge in CircleUp, the exact directional metadata credentials, JWT forwarding rules, and RPC allowlists.

| Caller (`x-service-name`) | Target DNS & Port | Credential Env Var (`x-service-key`) | Allowed RPCs | User JWT (`authorization: Bearer`) | Primary Client Module |
|---|---|---|---|---|---|
| `group-service` | `auth-user-service:50051` | `GROUP_TO_AUTH_GRPC_KEY` | `GetUserProfile`, `GetUsersByIds` | Not sent (service-only) | [auth.client.js](../../services/group-service/src/grpc/auth.client.js) |
| `media-service` | `auth-user-service:50051` | `MEDIA_TO_AUTH_GRPC_KEY` | `GetUserDetails`, `CheckUserStatus` | Not sent (service-only) | [authClient.js](../../services/media-service/src/grpc/authClient.js) |
| `auth-user-service` | `group-service:50052` | `AUTH_TO_GROUP_GRPC_KEY` | `CheckGroupExists`, `CheckMembership`, `CheckGroupPermission`, `GetStorageLimit`, `CheckFeatureEnabled`, `GetGroupRules` | Required for all except `CheckGroupExists` | [group.client.js](../../services/auth-user-service/src/grpc/client/group.client.js) |
| `media-service` | `group-service:50052` | `MEDIA_SERVICE_GRPC_KEY` | `CheckGroupExists`, `CheckMembership`, `CheckGroupPermission`, `GetStorageLimit`, `CheckFeatureEnabled`, `GetGroupRules` | Required for all except `CheckGroupExists` | [groupClient.js](../../services/media-service/src/grpc/groupClient.js) |
| `location-service` | `group-service:50052` | `LOCATION_SERVICE_GRPC_KEY` | `CheckMembership` **only** | **Required** | [group.client.js](../../services/location-service/src/grpc/group.client.js) |
| `auth-user-service` | `location-service:50053` | `AUTH_SERVICE_SECRET` | `StopUserLocationSharing` **only** | Not sent (service-only) | [location.client.js](../../services/auth-user-service/src/grpc/client/location.client.js) |
| `group-service` | `location-service:50053` | `GROUP_TO_LOCATION_GRPC_KEY` | `GetGroupLiveLocations`, `GetGroupPins`, `DeleteGroupLocationData`, `StopMemberLocation` | Required on `GetGroupLiveLocations`, `GetGroupPins`; omitted on cleanup RPCs | [location.client.js](../../services/group-service/src/grpc/location.client.js) |
| `group-service` | `media-service:50054` | `GROUP_TO_MEDIA_GRPC_KEY` | All 9 `MediaService` RPCs | Not sent (service-only) | [media.client.js](../../services/group-service/src/grpc/media.client.js) |
| `api-gateway` *(optional)* | `media-service:50054` | `GATEWAY_TO_MEDIA_GRPC_KEY` | Read-only: `GetGroupStorageUsage`, `GetGroupMediaCount`, `GetGroupMediaSummary`, `GetMemberStorageUsage`, `GetGroupMedia`, `GetGroupProfileMedia` | Not sent (service-only) | *(external gateway)* |

## Explicitly Prohibited Calls (Enforced by Servers)
- `group-service` calling `AuthService.GetUserDetails` / `CheckUserStatus` → `UNAUTHENTICATED`
- `media-service` calling `AuthService.GetUserProfile` / `GetUsersByIds` → `UNAUTHENTICATED`
- `location-service` calling `CheckGroupExists` / `GetStorageLimit` / `GetGroupPermission` / `CheckFeatureEnabled` / `GetGroupRules` on Group → `PERMISSION_DENIED`
- `auth-user-service` calling `DeleteGroupLocationData` / `StopMemberLocation` / read RPCs on Location → `UNAUTHENTICATED`
- `group-service` calling `StopUserLocationSharing` on Location → `UNAUTHENTICATED`
- `api-gateway` calling `DeleteGroupMedia` / `UpdateGroupProfileMedia` / `DeleteGroupProfileMedia` on Media → `PERMISSION_DENIED`
