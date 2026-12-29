# Four-Service Unified Acceptance Testing Matrix

Status: **DRAFT / TRACKING BASELINE**
Last updated: 2026-12-24 (`origin/develop` `8369cc8`; `feature/group-grpc-integration` `f812f9b`; `origin/feature/auth-user` `4e6a1f7`)

> **Evidence distinction**: Never treat automated loopback TLS / mock-Supabase tests or empty-UUID reads as live populated end-to-end acceptance. Keep `DeleteGroupMedia` disconnected from Group production workflows until durable outbox design approval.

Legend:
- `PASS (auto/mock)` — Automated loopback TLS / unit / HTTP test with simulated peers or mock DB
- `PASS (Docker TLS, mock DB)` — Isolated Docker containers with real TLS certs/keys, mocked Supabase/JWT
- `PASS (Docker live, empty UUID)` — Isolated Docker containers hitting live Supabase with non-existent UUID
- `PENDING` — Requires dedicated test environment ([INTEGRATION_TEST_ENVIRONMENT.md](INTEGRATION_TEST_ENVIRONMENT.md)) or feature completion
- `BLOCKED` — Waiting on upstream branch/key/approval

---

## 1. Auth ↔ Group Matrix

| Test ID | Owner | Preconditions | Required Fixtures | Operation | Expected Result | Actual Result | Status | Cleanup Procedure |
|---|---|---|---|---|---|---|---|---|
| AG-01 | Auth + Group | Group `grpc-hardened-v2` running; fresh `AUTH_TO_GROUP_GRPC_KEY` | `GROUP_A` | `CheckGroupExists(GROUP_A)` (service-only, no JWT) | `exists=true` over TLS | Loopback + Docker mock: PASS; actual Auth client not run | `BLOCKED` (Auth Phase 2 + fresh key) | None (read-only) |
| AG-02 | Auth + Group | Same as AG-01 | `GROUP_A`, `USER_MEMBER` | `CheckMembership(GROUP_A, USER_MEMBER)` with member JWT | `is_member=true`, `role="MEMBER"` | Loopback + Docker mock: PASS; actual Auth client pending | `BLOCKED` | None |
| AG-03 | Auth + Group | Same as AG-01 | `GROUP_A`, `USER_NON_MEMBER` | `CheckMembership(GROUP_A, USER_NON_MEMBER)` with non-member JWT | `is_member=false`, `role=""` | Loopback + Docker mock: PASS; actual Auth client pending | `BLOCKED` | None |
| AG-04 | Auth + Group | Same as AG-01 | `GROUP_A`, `USER_OWNER`, `USER_MEMBER` | `CheckGroupPermission` (`MEDIA_DELETE`, `MEDIA_UPLOAD`) | Owner `allowed=true` for delete; Member `allowed=false` for delete, `true` for upload | Loopback + Docker mock: PASS; actual Auth client pending | `BLOCKED` | None |
| AG-05 | Auth + Group | Same as AG-01 + migration `012` | `GROUP_A`, `GROUP_A_RULES_LIMITS`, `USER_MEMBER` | `GetStorageLimit(GROUP_A, USER_MEMBER)` | `limit_bytes` string preserves `int64` precision (incl. `9007199254740991`) | Loopback + Docker mock: PASS; actual Auth client pending | `BLOCKED` | None |
| AG-06 | Auth + Group | Same as AG-01 + migration `013` | `GROUP_A`, `GROUP_A_FEATURES`, `USER_MEMBER`, `USER_NON_MEMBER` | `CheckFeatureEnabled(GROUP_A, user, "MEDIA_UPLOAD" / unknown)` | Enabled `true`, missing/disabled `false`; non-member `PERMISSION_DENIED` | Loopback + Docker mock: PASS; actual Auth client pending | `BLOCKED` | None |
| AG-07 | Auth + Group | Same as AG-01 + migration `013` | `GROUP_A`, `GROUP_A_RULES_LIMITS`, `USER_MEMBER` | `GetGroupRules(GROUP_A, USER_MEMBER)` | Returns `group_id`, string `limit_bytes` / `max_image_bytes`, boolean `features` map | Loopback + Docker mock: PASS; actual Auth client pending | `BLOCKED` | None |
| AG-08 | Group + Auth | `AUTH_GRPC_ENABLED` reconciled (`33f08b5` + hardening) | `USER_MEMBER`, `USER_OWNER` | Group → Auth `GetUserProfile`, `GetUsersByIds` (1–100) | Returns profiles; rejects empty / >100 batches & invalid UUIDs; `PGRST116`→`NOT_FOUND` | Automated loopback TLS (`auth-user-service/tests/grpc-auth.test.mjs`: 9/9) | `PASS (auto/mock)` / live `BLOCKED` | None |
| AG-09 | Auth + Group | Same as AG-01 | `GROUP_A`, `USER_MEMBER`, `USER_OWNER` | JWT forwarding & actor mismatch (`authorization` = member JWT, `request.user_id` = owner) | Missing/invalid JWT → `UNAUTHENTICATED`; mismatch → `PERMISSION_DENIED` | Loopback + Docker mock: PASS; actual Auth client pending | `BLOCKED` | None |
| AG-10 | Auth + Group | Same as AG-01 | `GROUP_A` | TLS CA/hostname/key negatives (wrong host, untrusted CA, reused `GROUP_TO_AUTH_GRPC_KEY`, dup metadata, wrong caller) | Host/CA → `UNAVAILABLE`; key/dup/identity → `UNAUTHENTICATED`; non-allowlisted RPC → `PERMISSION_DENIED` | Loopback + Docker mock (`grpc-hardened-v2`): PASS; cross-laptop TLS runbook ready | `BLOCKED` (Auth Phase 2 + fresh key) | Remove temp container/network |
| AG-11 | Auth + Group | Auth `001`/`002` applied | `USER_SUSPENDED`, `USER_APP_ADMIN_1`, `USER_APP_ADMIN_2` | Suspend user → attempt Group REST & Auth→Group RPC using old/refreshed token | Login/refresh blocked (`suspended`/`user_banned`); confirm whether existing access JWT is rejected until expiry or revoked | Not yet executed | `PENDING` | Reactivate test user / reset test DB |
| AG-12 | Auth + Group | Auth `001`/`002` applied | `USER_SUSPENDED` (deleted) | Delete user account → check Group membership/ownership behavior | Last-admin delete blocked (`LAST_ADMIN_LOCKOUT`); non-admin delete behavior documented (orphan membership cleanup owner TBD) | Not yet executed | `PENDING` | Reset test DB |

---

## 2. Group ↔ Location Matrix

| Test ID | Owner | Preconditions | Required Fixtures | Operation | Expected Result | Actual Result | Status | Cleanup Procedure |
|---|---|---|---|---|---|---|---|---|
| GL-01 | Group + Location | Merged Location `370dea6` (`8369cc8`) + Group `grpc-hardened-v2` | `GROUP_A`, `USER_MEMBER`, `USER_NON_MEMBER` | Location → Group `CheckMembership` (member & non-member) | Accurate `is_member`/`role`; all other 5 Group RPCs return `PERMISSION_DENIED` | Unit 10/10 + isolated Docker TLS mock DB (`22/22`): PASS | `PASS (Docker TLS, mock DB)` / real DB `PENDING` | None |
| GL-02 | Group + Location | Dedicated test DB | `GROUP_A`, `USER_MEMBER`, `LOC_LIVE_A_MEMBER`, `USER_NON_MEMBER` | Group → Location `GetGroupLiveLocations` (JWT forwarded) | Member receives active `LOC_LIVE_A_MEMBER`; non-member denied | Docker TLS mock DB: PASS; real DB not run | `PASS (Docker TLS, mock DB)` / real DB `PENDING` | Remove temp records |
| GL-03 | Group + Location | Dedicated test DB | `GROUP_A`, `USER_MEMBER`, `LOC_PIN_A`, `USER_NON_MEMBER` | Group → Location `GetGroupPins` (JWT forwarded) | Member receives `LOC_PIN_A`; non-member denied | Docker TLS mock DB: PASS; real DB not run | `PASS (Docker TLS, mock DB)` / real DB `PENDING` | Remove temp records |
| GL-04 | Group + Location | Migration `014` + cleanup worker running | `GROUP_A`, `GROUP_B`, `USER_MEMBER`, `LOC_LIVE_A_MEMBER`, `LOC_LIVE_B_OWNER` | Remove `USER_MEMBER` from `GROUP_A` (and repeat voluntary leave) | Denied removal creates 0 jobs; valid removal enqueues `StopMemberLocation`, worker stops `LOC_LIVE_A_MEMBER`, `LOC_LIVE_B_OWNER` untouched | Docker mock `StopMemberLocation` idempotency: PASS; real DB outbox flow pending | `PENDING` | Delete test outbox rows |
| GL-05 | Group + Location | Migration `014` + cleanup worker running | `GROUP_A`, `GROUP_B`, `LOC_LIVE_A_MEMBER`, `LOC_PIN_A`, `LOC_LIVE_B_OWNER`, `LOC_PIN_B` | Delete `GROUP_A` | Cascade deletes members (no duplicate member jobs), enqueues `DeleteGroupLocationData`, removes `GROUP_A` live/pins; `GROUP_B` intact | Docker mock `DeleteGroupLocationData`: PASS; real DB pending | `PENDING` | Reset test DB |
| GL-06 | Group + Location | Migration `014` (+ `015` when approved) | `GROUP_A`, `USER_MEMBER`, `LOC_LIVE_A_MEMBER` | Stop Location → remove member → verify retries/backoff → restart Location → verify completion | `attempts` increments with backoff; recovers to `outcome='done'` on restore; permanent fail on attempt 8 | Worker unit mock (`group-hardening.test.mjs`): PASS; live DB pending | `PENDING` | Delete test outbox rows |
| GL-07 | Group + Location | Migration `015` (after approval) | Synthetic outbox job / 2 worker processes | Stale lease rejection, concurrent `SKIP LOCKED`, unsupported op `review`, idempotent repeat RPC | Stale lease returns `false`; no duplicate lease; unsupported op → `review` (0 attempts); repeat stop/delete returns count `0` | Worker unit mock: PASS; SQL `015` unapplied | `PENDING` (migration `015` approval) | Reset test outbox |
| GL-08 | Group + Location | Same as GL-01 | — | TLS hostname mismatch, untrusted CA, key reuse (`LOCATION_SERVICE_GRPC_KEY` / `GROUP_TO_LOCATION_GRPC_KEY` / `AUTH_SERVICE_SECRET`), dup metadata | Fail-closed startup (missing `AUTH_SERVICE_SECRET` rejected); host/CA → `UNAVAILABLE`; auth/dup → `UNAUTHENTICATED` | Location `10/10` unit + Docker TLS `22/22` (1 startup + 21 client checks) | `PASS (Docker TLS, mock DB)` | Remove temp containers |

---

## 3. Auth ↔ Location Matrix

| Test ID | Owner | Preconditions | Required Fixtures | Operation | Expected Result | Actual Result | Status | Cleanup Procedure |
|---|---|---|---|---|---|---|---|---|
| AL-01 | Auth + Location | Auth `33f08b5` + Location `8369cc8` + shared `AUTH_SERVICE_SECRET` | `USER_SUSPENDED`, `LOC_LIVE_A_SUSPENDED`, `LOC_LIVE_B_OWNER` | `StopUserLocationSharing(USER_SUSPENDED)` from `auth-user-service` | Stops all active sessions for user across groups; `USER_OWNER` unaffected; `group-service` caller rejected (`PERMISSION_DENIED`) | `group-service` rejection verified in Docker TLS mock (`22/22`); Auth→Location live test pending | `PENDING` | Delete/reset test sessions |
| AL-02 | Auth + Location | Auth `001`/`002` + Location running | `USER_SUSPENDED`, `LOC_LIVE_A_SUSPENDED` | Suspend account (`PATCH /account/suspend` or admin suspend) | `assert_admin_action_allowed` runs → `StopUserLocationSharing` → `suspend_profile_guarded`; last active admin blocked (`LAST_ADMIN_LOCKOUT`) | Auth fault-injection exists on `33f08b5`; cross-service live run pending | `PENDING` | Reactivate user / reset DB |
| AL-03 | Auth + Location | Auth `001`/`002` + Location running | `USER_SUSPENDED`, `LOC_LIVE_A_SUSPENDED` | Delete account (`DELETE /account/:userId`) | Location sharing stopped before GoTrue deletion; last active admin blocked | Pending cross-service live run | `PENDING` | Reset test DB |
| AL-04 | Location + Auth | Dedicated Supabase Realtime test project | `GROUP_A`, `USER_MEMBER`, `USER_SUSPENDED`, `USER_NON_MEMBER` | Subscribe to group live-location updates → remove or suspend subscriber | Realtime authorization denies non-member / immediately revokes access on removal or suspension (verify policy & reconnect behavior) | Not implemented/verified in repo (`location` SQL DDL absent) | `PENDING` | Close test WS clients |
| AL-05 | Auth + Location | Stop Location in isolated test | `USER_SUSPENDED` | Suspend/delete while Location gRPC unavailable | Retries up to 3× per `33f08b5` client, then fails safely without corrupting profile state or leaving last admin locked out | Not live-tested cross-service | `PENDING` | Restart test Location |

---

## 4. Group ↔ Media Matrix

| Test ID | Owner | Preconditions | Required Fixtures | Operation | Expected Result | Actual Result | Status | Cleanup Procedure |
|---|---|---|---|---|---|---|---|---|
| GM-01 | Media + Group | Group + Media `grpc-tls-v3` | `GROUP_A`, `USER_OWNER`, `USER_MEMBER`, `USER_NON_MEMBER` | Media → Group all 6 RPCs (`CheckGroupExists`, `CheckMembership`, `CheckGroupPermission`, `GetStorageLimit`, `CheckFeatureEnabled`, `GetGroupRules`) | Expected auth/membership/permission/rules/limit results; JWT required except `CheckGroupExists` | `media-client-integration.test.mjs` (5/5) + `grpc-contract.test.mjs` (34/34) loopback TLS | `PASS (auto/mock)` / Media REST wiring `PENDING` | None |
| GM-02 | Group + Media | `grpc-tls-v3` + empty UUID | Random non-existent UUID | All 6 read-only Media RPCs (`GetGroupStorageUsage`, `GetGroupMediaCount`, `GetGroupMediaSummary`, `GetMemberStorageUsage`, `GetGroupMedia`, `GetGroupProfileMedia`) | Consistent empty responses (`0` bytes, `0` count, `items=[]`, `has_profile_media=false`) + TLS/auth/UUID/unknown-RPC rejections | `22/22` isolated live Docker checks against `circleup-media-service:grpc-tls-v3` | `PASS (Docker live, empty UUID)` | Temp containers removed |
| GM-03 | Group + Media | Dedicated disposable Media DB & `circle-up` bucket | `GROUP_A`, `MEDIA_1`, `MEDIA_2`, `MEDIA_3`, `USER_MEMBER` | Populated reads: `GetGroupStorageUsage`, `GetGroupMediaCount`, `GetGroupMediaSummary`, `GetMemberStorageUsage` | Exact byte sum (`file_size + coalesce(thumbnail_size,0)`), count=`2`, member usage=`MEDIA_1` only (`MEDIA_2`/`MEDIA_3` excluded) | Blocked by 10 legacy non-UUID rows in shared Media DB | `BLOCKED` (disposable fixture approval) | Delete test rows & bucket objects |
| GM-04 | Group + Media | Dedicated disposable Media DB & `circle-up` bucket | `GROUP_A`, `MEDIA_1` (w/ thumb), `MEDIA_2` (no thumb) | `GetGroupMedia(GROUP_A)` + probe signed URLs | Returns 2 items; HTTP `200` on signed URLs (never log URLs); `thumbnail_url` present on `MEDIA_1`, empty on `MEDIA_2` | Not live-tested | `BLOCKED` (disposable fixture approval) | Delete test objects |
| GM-05 | Group + Media | Dedicated disposable Media DB & `circle-up` bucket | `GROUP_A`, `MEDIA_1`, `MEDIA_2`, `MEDIA_3`, `PROFILE_MEDIA_A` | `GetGroupProfileMedia`, `UpdateGroupProfileMedia` (valid `MEDIA_2` & cross-group `MEDIA_3`), `DeleteGroupProfileMedia` (×2) | Valid update replaces profile; cross-group `MEDIA_3` → `NOT_FOUND`; repeat delete idempotent | Auth/UUID/routing covered in `media-service/tests/grpc-auth.test.mjs` (8/8); live DB skipped | `PASS (auto/mock)` / live `BLOCKED` | Delete test profile rows |
| GM-06 | Group + Media | Dedicated disposable Media DB & `circle-up` bucket | `GROUP_A`, `GROUP_B`, `MEDIA_1`, `MEDIA_2`, `MEDIA_3` | `DeleteGroupMedia(GROUP_A)` (×2) — **direct isolated test only, NOT wired to Group REST** | Removes `MEDIA_1` & `MEDIA_2` from DB & Storage (`deleted_count=2`), leaves `GROUP_B`/`MEDIA_3` intact; repeat returns `0` | Auth/UUID/routing covered in `media-service/tests/grpc-auth.test.mjs` (8/8); live DB skipped | `PASS (auto/mock)` / live `BLOCKED` | Delete `GROUP_B`/`MEDIA_3` |
| GM-07 | Media + Group | Media REST auth + Group gRPC wiring (future PR) | `GROUP_A`, `GROUP_A_FEATURES`, `GROUP_A_RULES_LIMITS`, `USER_MEMBER` | Upload media within/exceeding `max_image_bytes` & `limit_bytes`, disabled feature | Allowed uploads succeed with thumbnail; oversize/over-limit/disabled-feature rejected | Not yet wired in Media REST routes | `PENDING` | Delete test objects |
| GM-08 | Media | Media `getGroupMediaCount` bug fix (owner action) | Simulated DB outage | Call `GetGroupMediaCount` / `GetGroupMediaSummary` during Supabase failure | Returns sanitized `INTERNAL` (`"Media operation failed"`), **not** silent `0` | Currently swallows error and returns `0` (patch proposed in `INTEGRATION.md`) | `PENDING` (Media owner fix) | Restore DB |

---

## 5. Cross-Laptop & Pre-Cutover Gates

- Actual Auth → Group TLS testing uses [INTEGRATION.md](INTEGRATION.md) Section 6 (dedicated `<TEST_GRPC_PORT>`, Tailscale ACL + host firewall restricted to Auth laptop only, `group.crt` with `SAN=DNS:group-service`, shared `circleup-ca.pem`, zero `ssl_target_name_override`, fresh `AUTH_TO_GROUP_GRPC_KEY`).
- Do **not** enable `AUTH_GRPC_ENABLED=true` in shared `docker-compose.yml` or wire `DeleteGroupMedia` into Group REST/workers until their respective matrix rows pass live on disposable data and explicit deployment approval is granted.
