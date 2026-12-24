# Tasks — CircleUp-Group-gRPC

Last updated: 2026-12-24

## Completed Tasks

- [x] Canonical protos added (`proto/auth.proto`, `proto/media.proto`) and Media's `group.proto` aligned.
- [x] Group rules & feature flags RPCs (`CheckFeatureEnabled`, `GetGroupRules`) wired to migration 013 `get_group_rules`.
- [x] Group opt-in outbound clients implemented (`peer.client.js`, `auth.client.js`, `media.client.js`).
- [x] Group inbound `AUTH_SERVICE_GRPC_KEY` support and 6-RPC allowlist implemented and tested.
- [x] Media client upgraded (`groupClient.js`, `groupService.js`) to `MEDIA_SERVICE_GRPC_KEY`, JWT forwarding, deadlines, and `CheckGroupExists`-only service calls.
- [x] Media gRPC server secured with TLS, `x-service-name`/`x-service-key`, explicit 9-RPC allowlist, UUID checks, sanitized `INTERNAL` errors, `NOT_FOUND` mapping on `UpdateGroupProfileMedia`, fail-closed startup, `.env.example`, and `.dockerignore`.
- [x] Auth gRPC server (local worktree copy) secured with TLS, `x-service-name`/`x-service-key`, explicit 2-RPC allowlist, UUID & batch-size (1–100) validation, sanitized `INTERNAL` errors, `PGRST116`→`NOT_FOUND`, `user_ids` deduplication, fail-closed startup, `.env.example`, and `.dockerignore`.
- [x] Automated loopback TLS tests verified: **51/51 passing** (prior checkpoint).
- [x] Group directional key validation strengthened via shared `src/grpc/grpc.keys.js` across `grpc.auth.js`, `peer.client.js`, `location.client.js`, and `locationCleanup.js` (+ JWT whitespace/comma rejection in `location.client.js`).
- [x] Automated Group key-validation (`grpc-keys.test.mjs`: 4/4) and REST auth/JWT (`rest-auth.test.mjs`: 5/5, all 18 protected endpoints) regression tests added; full suite now **60/60 passing**.
- [x] Group REST, migration `001`–`014`, repository, deletion/outbox cleanup, and canonical proto compatibility audits completed (findings documented in `docs/INTEGRATION.md`).
- [x] Disposable Media DB/storage fixture plan prepared (`docs/MEDIA_FIXTURE_PLAN.md`), Auth `33f08b5` non-applied change proposal prepared (`docs/AUTH_PROPOSED_CHANGES.md`), and focused diff summaries prepared (`docs/DIFF_SUMMARY.md`).
- [x] Task 1: Created `AGENTS.md`, `services/group-service/AGENTS.md`, and `docs/*.md`.
- [x] Task 2: Compared local Auth changes against `origin/feature/auth-user` (`33f08b5`, no newer commits) and documented compatibility report + proposed changes.
- [x] Task 3: Built and verified isolated image `circleup-media-service:grpc-tls-v3` (`bc88a58224b5`) without touching `v2` or running containers; verified security markers present and secrets/certs excluded.
- [x] Task 4 (partial — empty-UUID live path complete): Executed 22/22 passing live isolated Docker checks (`circleup-media-service:grpc-tls-v3` + actual Group `media.client.js`/`peer.client.js` + shared Root CA/certs/key) covering TLS, hostname mismatch, untrusted CA, auth/metadata/UUID/unknown-RPC rejections, and 6 read-only RPCs against live Supabase.
- [x] Task 5: Audited directional service-key uniqueness (SHA-256 comparison, zero secrets exposed), Group/Location/Media/Auth validation logic, and Media `getGroupMediaCount` silent error bug; prepared proposed fixes without altering other developers' business logic.
- [x] Task 6: Updated all docs with actual verified results and per-service owner reports.

## Pending / Blocked Tasks

### Needs Disposable Data or Approval
- [ ] **Media populated-UUID live read test** (Owner: Media + Group) — *Blocked*: All 10 existing rows in Media's Supabase `media` table use non-UUID string IDs (`group_id` lengths 6/8, `uploaded_by` lengths 5/7) and `group_profile_media` has 0 rows. Requires either an approved UUID test fixture in a disposable DB/bucket or approved test rows before verifying non-zero totals, item mapping, thumbnails, and signed URLs live.
- [ ] **Media mutation RPC live test** (Owner: Media + Group) — *Blocked*: `DeleteGroupMedia`, valid `UpdateGroupProfileMedia`, and `DeleteGroupProfileMedia` require an isolated disposable Supabase database & storage fixture.
- [ ] **Replace common Media container** (Owner: Ops / Media) — *Approval-gated*: Do not replace `circleup-team-media-service-1` until `media.crt`/`media.key` mount path is finalized in `docker-compose.yml` and populated-UUID testing passes.
- [ ] **Durable `DeleteGroupMedia` cleanup workflow** (Owner: Group + Media) — Keep `media.client.js`'s `deleteGroupMedia` disconnected until an outbox/idempotent workflow (similar to migration 014) is agreed and tested against disposable data.

### Auth Reconciliation (prior baseline `33f08b5`; current upstream Phase 1 is `4e6a1f7`)
- [ ] **Reconcile Auth branch with local hardening** (Owner: Auth) — Preserve `33f08b5` account suspension/deletion/reactivation, last-admin migrations `001`/`002`, `location.client.js`, `authorizeAccountAction.js`, `authorizeAdmin.js`, `errors.js`, and `fault-injection.test.mjs`; port missing security hardening listed in [docs/INTEGRATION.md](INTEGRATION.md).
- [ ] **Verify Auth TLS cert mount & key filename consistency** (Owner: Auth + Ops) — Align `auth-service.key` (`33f08b5`) vs `auth.key` (local `.env.example`), move Auth REST bind from non-loopback `<TAILSCALE_IP>:5001` back to `127.0.0.1:5001` (or approve explicitly), and remove committed `services/auth-user-service/certs/auth.crt` if unintentional.
- [ ] **Populate Auth `.env` keys in target environment & run live Group→Auth Docker test** (Owner: Auth + Group) — `CircleUp-Group-gRPC/services/auth-user-service/.env` currently lacks `GROUP_TO_AUTH_GRPC_KEY`, `AUTH_SERVICE_GRPC_KEY`, `AUTH_SERVICE_SECRET`, and TLS config. Keep `AUTH_GRPC_ENABLED=false` until verified.

### Cross-Service Code Hardening (Proposed — Do Not Apply Silently)
- [ ] **Fix Media `getGroupMediaCount` error swallowing** (Owner: Media) — Throw database errors instead of logging and returning `0` (proposed patch in [docs/INTEGRATION.md](INTEGRATION.md)).
- [ ] **Media REST auth + Group RPC enforcement** (Owner: Media + Group) — Add Supabase JWT middleware (confirm Auth Supabase project config for Media) and enforce Group permissions/limits/features before storage operations.
- [ ] **Media Docker hardening** (Owner: Media) — Consider `USER node` and excluding `tests/` via `.dockerignore`.
- [x] **Group key-reuse symmetry** (Owner: Group) — Implemented via `services/group-service/src/grpc/grpc.keys.js` across `grpc.auth.js`, `peer.client.js`, `location.client.js`, and `locationCleanup.js`.
- [x] **Group REST hardening & cleanup worker `review` routing** (Owner: Group) — Implemented `error.middleware.js` (JSON `400`/`413`/`415`/sanitized `500`), 500-char description validation (ADR-010), sanitized `group.controller.js`/`invitation.controller.js` logging, resilient `uq_pending_group_recipient` matching, `locationCleanup.js` `review` routing + non-applied migration `015_location_cleanup_review.sql` (ADR-011), and regression suite `group-hardening.test.mjs` (**64/64 total tests passing**).
- [x] **Canonical `location.proto` comment cleanup** (Owner: Group) — Fixed mojibake comment (`ΓÇö` → `—`); wire contract unchanged (`services/location-service/src/proto/location.proto` left untouched).
- [x] **Fresh Group Docker image & final report** (Owner: Group) — Built `circleup-group-service:grpc-hardened-v1` (`75e19286ab2b`), passed secret-exclusion + isolated `--read-only` `/health` + malformed-JSON + unauth + `:50052` probes; wrote [docs/GROUP_SERVICE_REPORT.md](GROUP_SERVICE_REPORT.md).
- [x] **Final code review, test decoupling, migration 015 audit & local commit prep** (Owner: Group) — Split Media-client assertions into untracked `media-client-integration.test.mjs` (0 assertions lost); verified **47/47** Group-only on `origin/develop` (`b7fe882`) and **69/69** full suite; added explicit `REVOKE`/`GRANT` on `claim_location_cleanup()` in `015`; confirmed no remote branch drift via `git fetch origin`. See [docs/PR_PREPARATION.md](PR_PREPARATION.md).
- [ ] **Remaining deferred Group items** (Owner: Group) — Apply migration `015` when approved; add REST endpoints for `group_features`/`group_rules` (awaiting product requirements); enrich `getGroupMembers` with Auth profiles (after `33f08b5` reconciliation); add explicit `REVOKE` on `expire_previous_invitation()` (migration `006`); add outbox monitoring/retention and future Media cleanup outbox design.
- [x] **Standardize `AUTH_TO_GROUP_GRPC_KEY` with deprecated `AUTH_SERVICE_GRPC_KEY` alias** (Owner: Group) — Implemented in `grpc.keys.js`, `grpc.auth.js`, `.env.example`, and tests (`48/48` Group-only, `70/70` full); verified existing `group-tls/group.crt` (`DNS:group-service`, valid to `2027-03-22`, CA OK, key match); built `circleup-group-service:grpc-hardened-v2` (`e437f34bb565`) and passed isolated Auth-to-Group TLS smoke check (mock Supabase).
- [x] **Inspect Auth Phase 1 (`4e6a1f7`)** (Owner: Group) — Confirmed `4e6a1f7ebb59d9af02a8c0b97f4d13c51b298957` on `origin/feature/auth-user`; flagged missing `withMediaServiceAuth` export in `grpc.auth.js`, missing `GetUserDetails`/`CheckUserStatus` in `auth.proto`, missing `MEDIA_TO_AUTH_GRPC_KEY` in `.env.example`, and missing base `public.profiles` DDL.
- [ ] **Inspect & test actual Auth Phase 2 client** (Owner: Auth + Group) — *Blocked*: Phase 2 Auth-to-Group client is not pushed yet (`4e6a1f7` is Phase 1 only). Also awaiting the **fresh** coordinated `AUTH_TO_GROUP_GRPC_KEY` (previously exposed legacy `AUTH_SERVICE_GRPC_KEY` must not be reused).
- [x] **Cross-laptop Auth → Group Tailscale TLS runbook prepared** (Owner: Group) — Documented isolated container, dedicated `<TEST_GRPC_PORT>`, Tailscale ACL/firewall restriction examples, secret-file template, and full hostname verification in [docs/INTEGRATION.md](INTEGRATION.md) Section 6 (no firewall rules or ports applied).
- [x] **Isolated Group↔Location Docker TLS integration (`370dea6`)** (Owner: Group + Location) — Built `circleup-location-service:370dea6-test` (`24b58e3c09d1`, non-root `node`, zero secrets inside), passed Location's `service-auth.test.mjs` (**10/10**), verified existing `GROUP_TO_LOCATION_GRPC_KEY` and `LOCATION_SERVICE_GRPC_KEY` match and are distinct 64-hex keys (no replacement keys generated), and passed **22/22** isolated Docker TLS checks (1 fail-closed startup + 21 test-driver checks) across all 5 RPCs using real TLS/keys + **mocked** in-memory Supabase/JWT. Temp containers/network removed.
- [ ] **Location key-reuse & format hardening** (Owner: Location) — **Done in `origin/feature/location` @ `370dea6`**; pending deployment to common container and membership-generation check before production cleanup worker use.
- [ ] **Production Location cleanup safety** (Owner: Group + Location) — Membership generation check on stop, monitoring for `review`/`failed` outbox rows, minimal worker secret config (per [cleanup-guide.md](../cleanup-guide.md)).

### Git / Release
- [x] **PR #18 merged to `origin/develop` (`0bd7153`)** — Contains the initial 7 Group-only commits (`66fc9e7`–`9608da2`).
- [x] **PR #19 merged to `origin/develop` (`8369cc8`)** — Contains Location hardening `370dea6`.
- [x] **Follow-up Group PR #20 merged to `origin/develop` (`5f688d4`)** — Contains `845b4a8`, `f812f9b`, and `f72e67a`.
- [x] **Shared-fixture strategy pivot & read-only DB inventory** — Cancelled dedicated hosted project; preserved dedicated-project blocklists; created default-deny shared-fixture validator/harnesses/Compose (cleanup worker disabled by default); verified all 4 services share the same Supabase project and captured baseline counts (`PGRST106` blocks catalog metadata; SQL owner queries provided in [docs/SHARED_FIXTURE_PLAN.md](SHARED_FIXTURE_PLAN.md)).
- [ ] **Pending external blockers / approvals** — DB-owner catalog SQL export, Location `services/location-service/docs/*` push, Media schema/error-handling/REST auth PRs, Auth `4e6a1f7` fixes (`withMediaServiceAuth`, `auth.proto`, `.env.example`, trimming) + Phase 2 + fresh `AUTH_TO_GROUP_GRPC_KEY`, explicit write/destructive fixture run approvals, migration `015` (isolated only), and common cleanup worker isolation before any deletion-triggering tests.
