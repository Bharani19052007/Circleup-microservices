# Final Code Review & Pull Request Preparation — CircleUp Group Service

Status: **LOCAL GROUP-ONLY COMMITS CREATED — STOPPED AT PUSH APPROVAL CHECKPOINT**
Date: 2026-12-24
Branch: `feature/group-grpc-integration` (base `b7fe882ef1b7ec9672959f5bba0114ecd090399e`)
No commits, pushes, merges, deployments, migrations, key rotations, or shared DB changes have been executed.

---

## 1. Remote Branch State (`git ls-remote --heads origin`)

| Branch | Commit | Note |
|---|---|---|
| `origin/develop` | `b7fe882ef1b7ec9672959f5bba0114ecd090399e` | Base of `CircleUp-Group-gRPC` |
| `origin/feature/auth-user` | `33f08b5c1dd3e93062c8a3a138aef39fcc4c6225` | Active Auth branch (do not overwrite) |
| `origin/feature/groups` | `517198c052b089c5d11daa02b1694adfd9cba75f` | Prior Group branch |
| `origin/feature/location` | `e388b6a1437f57a0ac15ddf2a4cdaea3c9acb576` | Location branch |
| `origin/feature/media` | `cf02df71af9939bdf83708701021d2e600d01d2f` | Media branch |

---

## 2. Final Code Review Findings (Group-Owned Scope)

| Review Category | Result | Details |
|---|---|---|
| Auth & authorization bypasses | **PASS** | All 18 non-health REST routes run `authenticate` middleware (`401`/`503`). Owner/member/admin checks enforced in services and Postgres RPCs (`FOR UPDATE`/`FOR NO KEY UPDATE`). |
| JWT identity handling | **PASS** | REST derives actor ID exclusively from `req.user.id`; `PATCH /api/groups/:groupId` rejects unknown fields (`owner_id` spoofing → `400`). gRPC enforces `request.user_id === identity.userId` (`PERMISSION_DENIED`) on all RPCs except service-only `CheckGroupExists`. |
| gRPC permission enforcement | **PASS** | `location-service` restricted to `CheckMembership` only; `auth-user-service` allowlisted for the 6 `GroupService` RPCs; `media-service` authenticated with distinct 64-hex key. |
| TLS verification | **PASS** | `peer.client.js` and `location.config.js` use `grpc.credentials.createSsl(ca)` with no hostname overrides and no `NODE_TLS_REJECT_UNAUTHORIZED=0`. |
| Directional key validation | **PASS** | Shared `src/grpc/grpc.keys.js` enforces 64-hex format + constant-time `timingSafeEqual` uniqueness across all 6 keys in `grpc.auth.js`, `peer.client.js`, `location.client.js`, and `locationCleanup.js`. |
| Database consistency | **PASS** | All migrations `001`–`014` match JS repositories/workers. Additive `015_location_cleanup_review.sql` matches `locationCleanup.js` and `014`'s schema constraints. |
| Input validation | **PASS** | UUID validation on gRPC & REST IDs; `name` ≤100, `description` ≤500 (ADR-010); `limit_bytes` non-negative safe integer; JWT whitespace/comma check in `location.client.js`. |
| Error handling | **PASS** | Centralized `error.middleware.js` returns JSON `400`/`413`/`415`/`500` (no Express HTML or stack leaks). Controllers log `{ name, code }` only on `500`s. `isDuplicatePendingInvitationError` matches `23505` + word-bounded `uq_pending_group_recipient`. |
| Race conditions | **NOTE** | Membership-generation guard for rejoin-during-cleanup-RPC remains a documented production prerequisite between Group & Location (`cleanup-guide.md`). |
| Backward compatibility | **PASS** | Existing REST status codes, response shapes, and `locationCleanup.js` transient retry behavior preserved (`review_location_cleanup` falls back safely when `015` is absent). |
| Accidental secret exposure | **PASS** | Regex scan across all Group `src/`, `tests/`, `migrations/`, and `proto/` files found **0** matches for `sb_secret`, JWTs (`eyJ...`), private key headers, or hardcoded 64-hex literals. `.env*`, certs, keys, and `node_modules` are gitignored and absent from `git status`. |
| Minor non-blocking note | **OK** | `grpc.auth.js` retains `.trim()` on metadata values for backward compatibility; Media & Auth enforce exact untrimmed values. Not changed to avoid unrequested behavior shift. |

---

## 3. Migration `015_location_cleanup_review.sql` Review

- **SQL syntax & transaction safety**: Valid PostgreSQL PL/pgSQL inside `BEGIN; SET LOCAL lock_timeout = '5s'; ... COMMIT;`.
- **Function signatures**:
  - `group_service.review_location_cleanup(p_id uuid, p_lease uuid, p_reason text DEFAULT 'unsupported_operation') RETURNS boolean`
  - `group_service.claim_location_cleanup() RETURNS SETOF group_service.location_cleanup_outbox` (identical signature to migration `014`).
- **Concurrent worker behavior**: `FOR UPDATE SKIP LOCKED` preserved; concurrent workers cannot double-claim.
- **Claim ownership & stale claims**: `review_location_cleanup` checks `WHERE id = p_id AND lease_token = p_lease AND finished_at IS NULL`; expired/reclaimed workers receive `false` (`'lease lost'`) and cannot overwrite new outcomes. `NULL` `p_id`/`p_lease` safely update 0 rows.
- **Valid state transitions**: Sets `outcome = 'review'`, `finished_at = now()`, `lease_token = NULL`, `last_error = left(coalesce(nullif(btrim(p_reason), ''), 'unsupported_operation'), 64)` — satisfies both `CHECK` constraints in `014`.
- **`SECURITY DEFINER` & `search_path`**: Both functions use `SECURITY DEFINER SET search_path = ''` and fully qualified `group_service.*` names.
- **Permissions (`GRANT`/`REVOKE`)**: **Tightened during this review** to explicitly `REVOKE ALL` from `PUBLIC, anon, authenticated` and `GRANT EXECUTE` to `service_role` on **both** `review_location_cleanup` and `claim_location_cleanup` (defense-in-depth).
- **Backward compatibility**: Purely additive; no columns altered, no existing rows touched, `locationCleanup.js` falls back cleanly if `015` is not installed.

### Exact Application & Verification Procedure (DO NOT RUN WITHOUT APPROVAL)

1. Run [015_location_cleanup_review.sql](file:///c:/Users/madhusuthanan/OneDrive/Desktop/CircleUp-Group-gRPC/services/group-service/migrations/015_location_cleanup_review.sql) once as schema owner in the Group Supabase SQL editor (after `014`).
2. Verify installation (read-only):
   ```sql
   SELECT p.proname,
          pg_get_function_identity_arguments(p.oid) AS args,
          p.prosecdef AS security_definer,
          p.proconfig AS config
   FROM pg_proc p
   JOIN pg_namespace n ON n.oid = p.pronamespace
   WHERE n.nspname = 'group_service'
     AND p.proname IN ('claim_location_cleanup', 'review_location_cleanup')
   ORDER BY p.proname;

   SELECT routine_name, grantee, privilege_type
   FROM information_schema.role_routine_grants
   WHERE routine_schema = 'group_service'
     AND routine_name IN ('claim_location_cleanup', 'review_location_cleanup')
   ORDER BY routine_name, grantee;
   ```
   Expected: both functions exist with `security_definer = true`, `config = {search_path=}`, and `EXECUTE` granted only to `service_role` (and owner).

### Exact Rollback SQL (Zero Data Loss)

```sql
BEGIN;
SET LOCAL lock_timeout = '5s';
DROP FUNCTION IF EXISTS group_service.review_location_cleanup(uuid, uuid, text);
CREATE OR REPLACE FUNCTION group_service.claim_location_cleanup()
RETURNS SETOF group_service.location_cleanup_outbox
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
    job group_service.location_cleanup_outbox;
BEGIN
    SELECT * INTO job FROM group_service.location_cleanup_outbox
    WHERE finished_at IS NULL AND available_at <= now()
    ORDER BY available_at,id LIMIT 1 FOR UPDATE SKIP LOCKED;
    IF NOT FOUND THEN RETURN; END IF;
    IF (job.operation = 'StopMemberLocation' AND EXISTS (
        SELECT FROM group_service.group_members WHERE group_id=job.group_id AND user_id=job.user_id
    )) OR (job.operation = 'DeleteGroupLocationData' AND EXISTS (
        SELECT FROM group_service.groups WHERE id=job.group_id
    )) THEN
        UPDATE group_service.location_cleanup_outbox SET finished_at=now(),outcome='review',
            last_error='identity_present',lease_token=NULL WHERE id=job.id;
        RETURN;
    END IF;
    RETURN QUERY UPDATE group_service.location_cleanup_outbox
        SET attempts=attempts+1,lease_token=gen_random_uuid(),available_at=now()+interval '60 seconds'
        WHERE id=job.id RETURNING *;
END;
$$;
REVOKE ALL ON FUNCTION group_service.claim_location_cleanup() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION group_service.claim_location_cleanup() TO service_role;
NOTIFY pgrst, 'reload schema';
COMMIT;
```

---

## 4. Five-Bucket File Classification & Exclusion Check

Excluded automatically (verified absent from `git status`): `.env`, `.env.*`, private keys, certs, `node_modules/`, temporary scratch files.

### Bucket 1 — Group-Owned Implementation (17 files)
- `services/group-service/.env.example`
- `services/group-service/src/app.js`
- `services/group-service/src/controllers/group.controller.js`
- `services/group-service/src/controllers/groupSettings.controller.js`
- `services/group-service/src/controllers/invitation.controller.js`
- `services/group-service/src/grpc/auth.client.js`
- `services/group-service/src/grpc/group.grpc.repository.js`
- `services/group-service/src/grpc/group.grpc.service.js`
- `services/group-service/src/grpc/grpc.auth.js`
- `services/group-service/src/grpc/grpc.keys.js`
- `services/group-service/src/grpc/location.client.js`
- `services/group-service/src/grpc/media.client.js`
- `services/group-service/src/grpc/peer.client.js`
- `services/group-service/src/middleware/error.middleware.js`
- `services/group-service/src/services/group.service.js`
- `services/group-service/src/services/invitation.service.js`
- `services/group-service/src/workers/locationCleanup.js`
*(17 files total in Bucket 1.)*

### Bucket 2 — Canonical Shared Protos (Team Review — 3 files)
- `proto/auth.proto` (matches `b7fe882:services/auth-user-service/src/proto/auth.proto`)
- `proto/media.proto` (matches `b7fe882:services/media-service/src/proto/media.proto`)
- `proto/location.proto` (comment encoding fix `ΓÇö` → `—`; schema matches `b7fe882:services/location-service/src/proto/location.proto`)

### Bucket 3 — Group Tests & Migrations (5 files)
- `services/group-service/migrations/015_location_cleanup_review.sql` *(proposed, NOT applied)*
- `services/group-service/tests/grpc-keys.test.mjs`
- `services/group-service/tests/rest-auth.test.mjs`
- `services/group-service/tests/group-hardening.test.mjs`
- `services/group-service/tests/grpc-contract.test.mjs` *(Group-independent — Media-client assertions extracted to `media-client-integration.test.mjs`)*

### Bucket 4 — Project Documentation (13 files)
- `AGENTS.md`
- `services/group-service/AGENTS.md`
- `GROUP-GRPC.md`
- `docs/PROJECT_STATUS.md`
- `docs/REQUIREMENTS.md`
- `docs/TASKS.md`
- `docs/INTEGRATION.md`
- `docs/DECISIONS.md`
- `docs/GROUP_SERVICE_REPORT.md`
- `docs/MEDIA_FIXTURE_PLAN.md`
- `docs/AUTH_PROPOSED_CHANGES.md`
- `docs/DIFF_SUMMARY.md`
- `docs/PR_PREPARATION.md`

### Bucket 5 — EXCLUDE From Group-Only PR (Cross-Service — 17 files)
- **Auth (do not overwrite `origin/feature/auth-user` @ `33f08b5`)**:
  `services/auth-user-service/.dockerignore`, `.env.example`, `src/grpc/grpc.auth.js`, `src/grpc/grpc.server.js`, `src/grpc/handlers/auth.handler.js`, `src/server.js`, `tests/grpc-auth.test.mjs`
- **Media (separate Media PR)**:
  `services/media-service/.dockerignore`, `.env.example`, `src/grpc/groupClient.js`, `src/grpc/grpc.auth.js`, `src/grpc/mediaServer.js`, `src/proto/group.proto`, `src/server.js`, `src/services/groupService.js`, `tests/grpc-auth.test.mjs`
- **Cross-service Media-client test (future Media PR)**:
  `services/group-service/tests/media-client-integration.test.mjs`

---

## 5. Task 4 — Final Verification & Group-Only Independence Result

1. **Full workspace automated suite (7 files)**: **69/69 passing** (`FULL_EXIT=0`, 3.0s).
2. **`git fetch origin` remote check**: No remote branch drift (`origin/develop` `b7fe882`, `origin/feature/auth-user` `33f08b5`, `origin/feature/media` `cf02df7`, `origin/feature/location` `e388b6a`, `origin/feature/groups` `517198c`).
3. **Isolated Group-only snapshot (`git archive origin/develop` + Buckets 1–3 only, ZERO Auth/Media edits)**: **47/47 PASSING** (`GROUP_ONLY_EXIT=0`) after splitting Media-client assertions into untracked `media-client-integration.test.mjs` (0 assertions lost, 0 Media business logic modified).

---

## 6. Exact File-Specific Staging Commands & Proposed Commit Messages (DO NOT EXECUTE YET)

*(Never use `git add .` or `git add -A`.)*

```powershell
# Commit 1 — Canonical shared protos
git add -- proto/auth.proto proto/media.proto proto/location.proto
# Proposed message: chore(proto): align canonical auth, media, and location protos

# Commit 2 — Group gRPC rules RPCs and inbound Auth role
git add -- services/group-service/.env.example services/group-service/src/grpc/group.grpc.repository.js services/group-service/src/grpc/group.grpc.service.js services/group-service/src/grpc/grpc.auth.js
# Proposed message: feat(group-grpc): implement migration 013 rules RPCs and inbound auth role

# Commit 3 — Opt-in Auth/Media clients and shared directional key validation
git add -- services/group-service/src/grpc/grpc.keys.js services/group-service/src/grpc/peer.client.js services/group-service/src/grpc/auth.client.js services/group-service/src/grpc/media.client.js services/group-service/src/grpc/location.client.js
# Proposed message: feat(group-grpc): add opt-in peer clients and shared directional key validation

# Commit 4 — Group REST hardening
git add -- services/group-service/src/app.js services/group-service/src/middleware/error.middleware.js services/group-service/src/services/group.service.js services/group-service/src/services/invitation.service.js services/group-service/src/controllers/group.controller.js services/group-service/src/controllers/invitation.controller.js services/group-service/src/controllers/groupSettings.controller.js
# Proposed message: fix(group-rest): add error middleware, description limit, and error sanitization

# Commit 5 — Cleanup worker review routing + proposed migration 015
git add -- services/group-service/src/workers/locationCleanup.js services/group-service/migrations/015_location_cleanup_review.sql
# Proposed message: fix(group-worker): route unsupported cleanup operations to review state

# Commit 6 — Group-independent tests (media-client-integration.test.mjs stays unstaged/untracked for future Media PR)
git add -- services/group-service/tests/grpc-contract.test.mjs services/group-service/tests/grpc-keys.test.mjs services/group-service/tests/rest-auth.test.mjs services/group-service/tests/group-hardening.test.mjs
# Proposed message: test(group): add Group-independent gRPC, key validation, REST auth, and hardening tests

# Commit 7 — Project docs & reports
git add -- AGENTS.md services/group-service/AGENTS.md GROUP-GRPC.md docs/PROJECT_STATUS.md docs/REQUIREMENTS.md docs/TASKS.md docs/INTEGRATION.md docs/DECISIONS.md docs/GROUP_SERVICE_REPORT.md docs/MEDIA_FIXTURE_PLAN.md docs/AUTH_PROPOSED_CHANGES.md docs/DIFF_SUMMARY.md docs/PR_PREPARATION.md
# Proposed message: docs: add AGENTS.md, integration reports, and PR preparation docs
```

---

## 7. Proposed Pull Request Title & Description

**Title**: `feat(group-service): harden gRPC integration, directional key validation, REST error handling, and cleanup worker`

**Description**:

> ### Summary
> Completes Group Service gRPC and REST hardening on `feature/group-grpc-integration` (base `b7fe882`), keeping Auth and Media service-side changes separated for their owning branches.
>
> - **REST endpoint inventory (20 endpoints; 18 JWT-protected)**: `/`, `/health`, `/api/groups` CRUD + members + leave + transfer-ownership + storage + invitations + join/accept/decline/revoke. All 18 protected endpoints enforce verified Supabase JWTs and derive actor identity solely from `req.user.id`.
> - **Incoming gRPC (`circleup.group.v1.GroupService`, `:50052` TLS)**: `CheckGroupExists` (service-only), `CheckMembership` (sole RPC allowed for `location-service`), `CheckGroupPermission`, `GetStorageLimit`, `CheckFeatureEnabled`, `GetGroupRules` (migration 013). Optional `AUTH_SERVICE_GRPC_KEY` inbound Auth role allowlisted for all 6 RPCs.
> - **Outgoing gRPC**: Active `location.client.js` (4 RPCs, hardened key/JWT checks); opt-in `auth.client.js` (2 RPCs) and `media.client.js` (9 RPCs; `DeleteGroupMedia` remains intentionally disconnected).
> - **Security improvements**: Shared `grpc.keys.js` enforces 64-hex + constant-time uniqueness across all 6 directional keys (`grpc.auth.js`, `peer.client.js`, `location.client.js`, `locationCleanup.js`); centralized `error.middleware.js` returns JSON `400`/`413`/`415`/sanitized `500`; `group.service.js` enforces `name` ≤100 and `description` ≤500 (ADR-010); controllers log `{ name, code }` only on `500`s; resilient `23505` duplicate-invitation check (`uq_pending_group_recipient`).
> - **Database migrations**: `001`–`014` unchanged; additive `015_location_cleanup_review.sql` proposed (NOT applied) to route unsupported cleanup operations directly to `'review'` with safe fallback if absent.
> - **Canonical protos**: Adds `proto/auth.proto`, `proto/media.proto`; fixes comment encoding in `proto/location.proto` (no wire changes).
>
> ### Verification
> - **Group-only automated suite (standalone on `origin/develop` `b7fe882`)**: **47/47 passing** (Group contract: 34, Group keys: 4, Group REST auth/18 endpoints: 5, Group hardening: 4).
> - **Full cross-service loopback TLS/HTTP suite**: **69/69 passing** (adds `media-client-integration.test.mjs`: 5 [preserved outside this PR for Media's PR], Media auth: 8, Auth auth: 9).
> - **Isolated Group Docker image** (`circleup-group-service:grpc-hardened-v1`, `75e19286ab2b`): non-root `node`, zero secrets/env/certs inside, `--read-only` smoke test passed `/health` `200`, malformed JSON `400`, unauth `401`, and TLS `:50052` listening.
> - **Isolated live Docker Group→Media test** (`circleup-media-service:grpc-tls-v3`): **22/22 passing** against an **empty-UUID fixture** (TLS, hostname mismatch, untrusted CA, auth/metadata/UUID/unknown-RPC rejections, 6 read-only Supabase calls).
> - **`git diff --cached --check`**: exit `0`; secret scan on staged content: **0** hits.
>
> ### Deployment Instructions
> 1. Obtain team review on `proto/*` and merge PR.
> 2. Optionally apply `services/group-service/migrations/015_location_cleanup_review.sql` once as schema owner in Group Supabase SQL editor (worker falls back safely if absent).
> 3. Confirm all 6 directional keys in Group env are distinct 64-hex values (no rotation required unless coordinated).
> 4. Roll out `circleup-group-service:grpc-hardened-v1` (REST + cleanup worker) keeping `AUTH_GRPC_ENABLED=false` and `DeleteGroupMedia` disconnected.
> 5. Verify `/health` (`200`), malformed JSON (`400` JSON), unauth (`401`), and existing Group↔Location `CheckMembership` + outbox logs.
>
> ### Known Limitations, Team Dependencies & Rollback
> - **Pending (not verified / not enabled)**: Populated UUID Media reads & signed URLs (all 10 existing Media rows are non-UUID strings; 0 `group_profile_media` rows), live Media mutation RPCs (awaiting disposable fixture plan in `docs/MEDIA_FIXTURE_PLAN.md`), Auth `33f08b5` reconciliation (`docs/AUTH_PROPOSED_CHANGES.md`), Location key-reuse hardening & membership-generation cleanup guard, coordinated key rotation, and durable `DeleteGroupMedia` outbox.
> - **Rollback**: Redeploy prior `circleup-group-service:grpc-auth-v2` (or `1.0.0`) image; if `015` was applied, run the exact rollback SQL in `docs/PR_PREPARATION.md` Section 3 (zero data loss).

---

## 8. Recommended Deployment Sequence & Remaining Blockers

1. **Approve & commit Group-only PR** (resolving whether `grpc-contract.test.mjs` waits for Media's client PR).
2. **Coordinate Media PR** (`group.proto`, `groupClient.js`, `groupService.js`, `mediaServer.js`, `grpc.auth.js`, plus proposed `getGroupMediaCount` fix).
3. **Approve disposable Media DB/storage fixture** (`docs/MEDIA_FIXTURE_PLAN.md`) to live-verify populated UUID reads and mutation RPCs before cutting over `circleup-team-media-service-1` to `v3`.
4. **Auth owner reconciles `origin/feature/auth-user` (`33f08b5`)** per `docs/AUTH_PROPOSED_CHANGES.md`, then runs live Group↔Auth Docker TLS verification before setting `AUTH_GRPC_ENABLED=true`.
5. **Location owner hardens `location.server.js`** and adds membership-generation enforcement for rejoin-during-cleanup races.
6. **Group staging cutover**: apply migration `015` (optional), switch to `circleup-group-service:grpc-hardened-v1`, keep `DeleteGroupMedia` disconnected until a durable Media outbox is designed and tested.
