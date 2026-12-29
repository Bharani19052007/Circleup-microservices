# Protocol Buffer Contracts

Canonical root definitions live in [`/proto/`](../../proto/), and local copies in service directories match those schemas:

- [`proto/auth.proto`](../../proto/auth.proto) — `package circleup.auth.v1;`
- [`proto/group.proto`](../../proto/group.proto) — `package circleup.group.v1;`
- [`proto/location.proto`](../../proto/location.proto) — `package circleup.location.v1;`
- [`proto/media.proto`](../../proto/media.proto) — `package circleup.media.v1;`

All loaders configure `@grpc/proto-loader` with `keepCase: true`, `longs: String`, `enums: String`, `oneofs: true`.

---

## 1. AuthService (`circleup.auth.v1.AuthService`)

| RPC | Request | Response | Authorized Caller |
|---|---|---|---|
| `GetUserProfile` | `GetUserProfileRequest { string user_id = 1; }` | `GetUserProfileResponse { UserProfile profile = 1; }` | `group-service` |
| `GetUsersByIds` | `GetUsersByIdsRequest { repeated string user_ids = 1; }` *(max 100)* | `GetUsersByIdsResponse { repeated UserProfile profiles = 1; }` | `group-service` |
| `GetUserDetails` | `UserDetailsRequest { string user_id = 1; }` | `UserDetailsResponse { string user_id = 1; string username = 2; string display_name = 3; }` | `media-service` |
| `CheckUserStatus` | `UserStatusRequest { string user_id = 1; }` | `UserStatusResponse { bool exists = 1; bool active = 2; }` | `media-service` |

---

## 2. GroupService (`circleup.group.v1.GroupService`)

| RPC | Request | Response | Notes |
|---|---|---|---|
| `CheckGroupExists` | `CheckGroupExistsRequest { string group_id = 1; }` | `CheckGroupExistsResponse { bool exists = 1; }` | Service-only auth |
| `CheckMembership` | `CheckMembershipRequest { string group_id = 1; string user_id = 2; }` | `CheckMembershipResponse { bool is_member = 1; string role = 2; }` | User JWT required; `user_id` must match JWT subject |
| `CheckGroupPermission` | `CheckGroupPermissionRequest { string group_id = 1; string user_id = 2; string permission = 3; }` | `CheckGroupPermissionResponse { bool allowed = 1; }` | User JWT required |
| `GetStorageLimit` | `GetStorageLimitRequest { string group_id = 1; string user_id = 2; }` | `GetStorageLimitResponse { string group_id = 1; optional uint64 limit_bytes = 2; optional uint64 used_bytes = 3; optional uint64 available_bytes = 4; optional bool over_limit = 5; bool usage_available = 6; }` | User JWT required; `defaults: false` preserves unset `optional` fields |
| `CheckFeatureEnabled` | `CheckFeatureEnabledRequest { string group_id = 1; string user_id = 2; string feature = 3; }` | `CheckFeatureEnabledResponse { bool enabled = 1; }` | User JWT required |
| `GetGroupRules` | `GetGroupRulesRequest { string group_id = 1; string user_id = 2; }` | `GetGroupRulesResponse { string group_id = 1; optional uint64 max_image_bytes = 2; optional uint64 limit_bytes = 3; map<string, bool> features = 4; }` | User JWT required |

---

## 3. LocationService (`circleup.location.v1.LocationService`)

| RPC | Request | Response | Authorized Caller |
|---|---|---|---|
| `StopUserLocationSharing` | `{ string user_id = 1; StopScope scope = 2; StopReason reason = 3; optional string session_id = 4; }` | `{ bool success = 1; string message = 2; int32 stopped_count = 3; }` | `auth-user-service` (`ALL_SESSIONS` only, no `session_id`) |
| `GetGroupLiveLocations` | `{ string group_id = 1; string user_id = 2; }` | `{ repeated LiveLocation locations = 1; }` | `group-service` + User JWT + membership |
| `GetGroupPins` | `{ string group_id = 1; string user_id = 2; }` | `{ repeated LocationPin pins = 1; }` | `group-service` + User JWT + membership |
| `DeleteGroupLocationData` | `{ string group_id = 1; }` | `{ bool success = 1; string message = 2; int32 deleted_live_locations_count = 3; int32 deleted_pins_count = 4; }` | `group-service` |
| `StopMemberLocation` | `{ string group_id = 1; string user_id = 2; }` | `{ bool success = 1; string message = 2; int32 stopped_count = 3; }` | `group-service` |

*Least-privilege client proto*: `services/auth-user-service/src/grpc/client/location.proto` declares only `StopUserLocationSharing` within `circleup.location.v1` for wire compatibility.

---

## 4. MediaService (`circleup.media.v1.MediaService`)

| RPC | Request | Response | Authorized Callers |
|---|---|---|---|
| `GetGroupStorageUsage` | `GroupRequest { string group_id = 1; }` | `StorageUsageResponse { string group_id = 1; int64 total_bytes = 2; double total_kb = 3; double total_mb = 4; }` | `group-service`, `api-gateway` |
| `GetGroupMediaCount` | `GroupRequest { string group_id = 1; }` | `GroupMediaCountResponse { int32 count = 1; }` | `group-service`, `api-gateway` |
| `GetGroupMediaSummary` | `GroupRequest { string group_id = 1; }` | `GroupMediaSummaryResponse { string group_id = 1; int32 media_count = 2; int64 total_bytes = 3; }` | `group-service`, `api-gateway` |
| `GetMemberStorageUsage` | `MemberStorageRequest { string group_id = 1; string user_id = 2; }` | `MemberStorageResponse { string group_id = 1; string user_id = 2; int64 total_bytes = 3; }` | `group-service`, `api-gateway` |
| `GetGroupMedia` | `GroupRequest { string group_id = 1; }` | `GroupMediaResponse { repeated MediaItem media = 1; }` | `group-service`, `api-gateway` |
| `DeleteGroupMedia` | `GroupRequest { string group_id = 1; }` | `DeleteGroupMediaResponse { bool success = 1; int32 deleted_count = 2; }` | `group-service` only |
| `GetGroupProfileMedia` | `GroupRequest { string group_id = 1; }` | `ProfileMediaResponse { string media_id = 1; string file_url = 2; }` | `group-service`, `api-gateway` |
| `UpdateGroupProfileMedia` | `UpdateGroupProfileMediaRequest { string group_id = 1; string media_id = 2; }` | `OperationResponse { bool success = 1; string message = 2; }` | `group-service` only |
| `DeleteGroupProfileMedia` | `GroupRequest { string group_id = 1; }` | `OperationResponse { bool success = 1; string message = 2; }` | `group-service` only |
