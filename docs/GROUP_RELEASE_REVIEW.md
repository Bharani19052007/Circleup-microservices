# Group Phase 2 release review

## Credential gates

All previously exposed secrets are compromised. No replacement is verified by this review. The reported Group replacement needs verification across both Group processes. Use references and access-controlled comparisons only. Never put secret values in tickets, commits, browser storage, URLs or logs.

| Consumer | Configuration names to reconcile |
|---|---|
| Group REST and gRPC | SUPABASE_SECRET_KEY for group_service, AUTH_SUPABASE_PUBLISHABLE_KEY for Supabase Auth |
| Location cleanup worker | Imports the Group Supabase client using SUPABASE_SECRET_KEY and uses GROUP_TO_LOCATION_GRPC_KEY. Verify its separately mounted runtime configuration |
| Auth | SUPABASE_SERVICE_ROLE_KEY, SUPABASE_PUBLISHABLE_KEY |
| Media | SUPABASE_SECRET_KEY |
| Location | SUPABASE_KEY |
| Group inbound | AUTH_TO_GROUP_GRPC_KEY, MEDIA_SERVICE_GRPC_KEY, LOCATION_SERVICE_GRPC_KEY |
| Group outbound | GROUP_TO_AUTH_GRPC_KEY, GROUP_TO_MEDIA_GRPC_KEY, GROUP_TO_LOCATION_GRPC_KEY |
| Additional owner coordination | MEDIA_TO_AUTH_GRPC_KEY and AUTH_SERVICE_SECRET for Auth to Location. Verify current owners' runtime names and distinctness |
| Future LiveKit | LIVEKIT_API_KEY and LIVEKIT_API_SECRET for server, room management and signed callbacks. Separate lab from deployment |

1. Inventory consumers and mark exposed versions for retirement. Verify project identifiers and credential classes without displaying values. Include automation and any old replicas.
2. After authorization, distribute fresh replacements using the team secret manager. Use separate random 64-hex credentials per gRPC direction. Configure only AUTH_TO_GROUP_GRPC_KEY for new deployments. Leave deprecated AUTH_SERVICE_GRPC_KEY unset. Never restore a compromised version on rollback.
3. Coordinate receiver and sender cutover in a maintenance window. Keep dependent features disabled on mismatches. Confirm CA trust, DNS SAN, read-only mounts, account checks, JWT binding and read-only health probes. Validate negative authentication and caller tests.
4. Revoke exposed credentials promptly with owner approval. Confirm rejection, monitor failures and audit residual consumers. Roll back code with fresh credentials or isolate the service until a replacement works. No production rotation occurred here.

## Compose precedence and network gates

- docker-compose.yml defines the common team stack. Do not change it for the lab. AUTH_GRPC_ENABLED remains false.
- compose.group.yaml is the earlier standalone Group development stack. compose.cleanup.yaml adds a separate cleanup worker. Do not include either in restricted review or tests.
- compose.group-tailscale.override.yaml is an existing untracked overlay applied last over the common base. Its !override lists replace ports and env_file and it pins a previous image. Preserve it for prior deployment context. Do not deploy this implementation using that old tag.
- services/group-service/compose.restricted.yaml is a separate future Group template. Use it alone with a reviewed immutable image, external rotated configuration, dedicated read-only cert directory and approved Tailscale address. It sets LIVEKIT_ENABLED=false explicitly. It does not inherit common networking, peer DNS or APISIX connectivity. Verify these separately. Never combine both deployment choices.
- services/group-service/demo/compose.yaml is loopback-only lab infrastructure. Use a unique project. No dependency on the common network.

Validate with docker compose config --quiet and placeholder files only. Check REST binds only to loopback and gRPC only to the approved Group interface. Before deployment verify effective Windows Firewall rules including overlapping Docker allow rules, Tailscale grants, DNS resolution to the SAN host, trusted CA and TLS. Prove the designated Auth laptop can connect with valid metadata, and an unauthorized source cannot establish TCP. Separately test a bad key from an authorized host. Never publish gRPC via Tailscale Serve.

## Cross-laptop media

Provide an approved HTTPS browser origin and WSS signaling with trusted certificates. Ensure both the browser and RoomService client can resolve and reach the signaling hostname. Establish a separate media path with advertised, routable ICE candidates and UDP mux or an approved port range plus ICE TCP fallback. Verify NAT mappings and authenticated TURN/TLS for restricted networks. Test UDP, forced relay and TCP fallback from independent laptops. Inspect selected ICE pairs, remote audio samples, decoded frames, reconnection and cleanup. No actual firewall, ACL or NAT change was made. Group gRPC connectivity alone says nothing about browser media reachability.

The SDK constructs a signaling query containing the access token. Disable query logging and request capture on the entire path and resolve the strict credential-free URL requirement before rollout. The attached demo and test harness are local development code only.

## Review scope

Branch feature/group-grpc-integration at f72e67a. Initial and final path sets coincide. The index was empty. This verification changed only src/calls/service.js and tests/calls.test.mjs under Group plus the seven status, task, decision, integration and LiveKit documents and this review. Other changes predate this pass.

[Final isolated results](LIVEKIT_TEST_REPORT.md#final-verification) | [HTTP and RPC inventories](INTEGRATION.md#2026-12-26-group-peer-audit) | [Authorization](LIVEKIT_API_CONTRACTS.md#approved-access-matrix)

Future restricted ingress requires REST 127.0.0.1:3002 and gRPC <GROUP_TAILSCALE_IP>:50052 from authorized Auth source <AUTH_TAILSCALE_IP>. No configuration applied.

### Proposed staging paths

Review complete files below before staging. Keep media-client-integration.test.mjs separate until the local Media dependencies are reproducible. Exclude root AGENTS.md, common Compose, existing Tailscale overlay, schema audit, shared fixture plan and all Auth and Media paths.

#### 1. Harden Group gRPC and validate Auth status

- services/group-service/src/grpc/auth.client.js
- services/group-service/src/grpc/group.grpc.controller.js
- services/group-service/src/grpc/grpc.auth.js
- services/group-service/src/grpc/location.client.js
- services/group-service/src/grpc/location.config.js
- services/group-service/src/grpc/peer.client.js
- services/group-service/tests/grpc-contract.test.mjs
- services/group-service/src/grpc/auth-status.proto

#### 2. Add opt-in Group calls, migration 016 and isolated tests

- services/group-service/.env.example
- services/group-service/Dockerfile.dockerignore
- services/group-service/package-lock.json
- services/group-service/package.json
- services/group-service/src/app.js
- services/group-service/src/server.js
- services/group-service/compose.restricted.yaml
- services/group-service/demo/compose.yaml
- services/group-service/demo/index.html
- services/group-service/demo/isolated-app.mjs
- services/group-service/demo/livekit.yaml
- services/group-service/demo/local-smoke.mjs
- services/group-service/demo/media-check.js
- services/group-service/demo/run-flow.mjs
- services/group-service/demo/serve.mjs
- services/group-service/migrations/016_group_calls.sql
- services/group-service/src/calls/http.js
- services/group-service/src/calls/service.js
- services/group-service/src/calls/store.js
- services/group-service/tests/calls.test.mjs
- services/group-service/tests/docker-smoke.mjs
- services/group-service/tests/postgres-smoke.mjs

#### 3. Document call contracts, test evidence and release gates

- docs/016_call_prerequisites.sql
- docs/GROUP_RELEASE_REVIEW.md
- docs/LIVEKIT_API_CONTRACTS.md
- docs/LIVEKIT_INTEGRATION.md
- docs/LIVEKIT_TEST_REPORT.md

#### Use git add -p for Phase 2 sections only and split unrelated planning edits

- docs/DECISIONS.md
- docs/INTEGRATION.md
- docs/PROJECT_STATUS.md
- docs/TASKS.md

#### Deferred cross-service test

- services/group-service/tests/media-client-integration.test.mjs

### Initial and final status by file

~~~text
 M AGENTS.md
 M docker-compose.yml
 M docs/DECISIONS.md
 M docs/INTEGRATION.md
 M docs/PROJECT_STATUS.md
 M docs/TASKS.md
 M services/auth-user-service/.dockerignore
 M services/auth-user-service/.env.example
 M services/auth-user-service/src/grpc/grpc.server.js
 M services/auth-user-service/src/grpc/handlers/auth.handler.js
 M services/auth-user-service/src/server.js
 M services/group-service/.env.example
 M services/group-service/Dockerfile.dockerignore
 M services/group-service/package-lock.json
 M services/group-service/package.json
 M services/group-service/src/app.js
 M services/group-service/src/grpc/auth.client.js
 M services/group-service/src/grpc/group.grpc.controller.js
 M services/group-service/src/grpc/grpc.auth.js
 M services/group-service/src/grpc/location.client.js
 M services/group-service/src/grpc/location.config.js
 M services/group-service/src/grpc/peer.client.js
 M services/group-service/src/server.js
 M services/group-service/tests/grpc-contract.test.mjs
 M services/media-service/.dockerignore
 M services/media-service/.env.example
 M services/media-service/src/grpc/groupClient.js
 M services/media-service/src/grpc/mediaServer.js
 M services/media-service/src/proto/group.proto
 M services/media-service/src/server.js
 M services/media-service/src/services/groupService.js
?? circleup-readonly-schema-audit.sql
?? compose.group-tailscale.override.yaml
?? docs/016_call_prerequisites.sql
?? docs/GROUP_RELEASE_REVIEW.md
?? docs/LIVEKIT_API_CONTRACTS.md
?? docs/LIVEKIT_INTEGRATION.md
?? docs/LIVEKIT_TEST_REPORT.md
?? docs/SHARED_FIXTURE_PLAN.md
?? services/auth-user-service/src/grpc/grpc.auth.js
?? services/auth-user-service/tests/grpc-auth.test.mjs
?? services/group-service/compose.restricted.yaml
?? services/group-service/demo/compose.yaml
?? services/group-service/demo/index.html
?? services/group-service/demo/isolated-app.mjs
?? services/group-service/demo/livekit.yaml
?? services/group-service/demo/local-smoke.mjs
?? services/group-service/demo/media-check.js
?? services/group-service/demo/run-flow.mjs
?? services/group-service/demo/serve.mjs
?? services/group-service/migrations/016_group_calls.sql
?? services/group-service/src/calls/http.js
?? services/group-service/src/calls/service.js
?? services/group-service/src/calls/store.js
?? services/group-service/src/grpc/auth-status.proto
?? services/group-service/tests/calls.test.mjs
?? services/group-service/tests/docker-smoke.mjs
?? services/group-service/tests/media-client-integration.test.mjs
?? services/group-service/tests/postgres-smoke.mjs
?? services/media-service/src/grpc/grpc.auth.js
?? services/media-service/tests/grpc-auth.test.mjs
~~~

## Phase 3 candidate

Candidate is local only. LiveKit remains disabled. Develop base `5f688d4a302276a1c2dfc309906aab5da6c00c6b`. Docker tag `circleup-group-service:rc-32ab2163592272`. Image ID `sha256:c7ecc16d502eab24eb772504756d0925de7436975628ca6fcd44c3337f99418f`. Source snapshot SHA-256 `63592272999ff4d49fe6a03a83d7cc728692f466c27e34742ccc11f0c2eba7ab`.

Export proto and services/group-service from that base using git archive. Overlay only the 30 Group files listed under commits 1 and 2. Include docs/016_call_prerequisites.sql and the committed develop copies services/auth-user-service/src/proto/auth.proto, services/media-service/src/proto/media.proto and services/location-service/src/proto/group.proto for the drift test. No teammate implementation or local Media integration test is required. Digest input is sorted relative paths with forward slashes, each followed by NUL and the binary SHA-256 of its exact bytes, excluding node_modules. Line ending conversion changes this digest. The image build copies the production package manifests, Group src and canonical proto only. No deployment configuration or test archive is baked in.

### Staging instructions for the three lists above

1. `feat(group): harden gRPC clients and add Auth account status verification`
2. `feat(group): implement authorized LiveKit voice and video calling`
3. `docs(group): record calling contracts, integration evidence and deployment gates`

The lists still apply. Include Phase 3 changes to the example TTL, calls service and HTTP config, demo, browser lab, call tests and Docker harness in commit 2. Include the SQL supplement and review documents in commit 3. Review the following edits with git add -p only after approval.

| File | Include through EOF starting at | Exclude |
|---|---|---|
| docs/DECISIONS.md | ADR-014 Approved Group calling policy | All earlier material |
| docs/INTEGRATION.md | 2026-12-26 Group peer audit | All earlier material |
| docs/PROJECT_STATUS.md | 2026-12-26 Group calling update | Existing edits around lines 4 and 20 |
| docs/TASKS.md | 2026-12-26 calling release gates | Auth and fixture planning around lines 34–36 and 60–63. Edit the combined hunk manually |

The Phase 2 file status block above is a local review record. Omit that block from a published review if team workspace paths are unnecessary. Confirm the staged diff contains exactly the 39 intended paths before any commit. No staging performed.

### Database owner guide

1. Use a read-only session for [the supplement](016_call_prerequisites.sql) only. It starts a read-only transaction and rolls back. It reads catalog metadata, without application rows or credential literals. The existing broad audit is a SELECT inventory with aggregate counts, bucket metadata, function settings and definitions of schema objects. It has no explicit read-only transaction. Treat its output as sensitive because configuration and definitions can embed secrets. Avoid circulating raw output.
2. Confirm the server major, group_service schema, gen_random_uuid, plpgsql, matching column types and nullability, valid keys and constraints, feature uniqueness and membership IDs. Review role checks, RLS including forced RLS, schema USAGE and service_role SELECT and BYPASSRLS. Confirm migration names are unused and the migration owner has DDL rights. Review baseline 001–014 including 013. Migration 015 is independent.
3. Check actual exposed schemas in Supabase API settings. The SQL session setting is only a hint. Verify schema cache and an authorized metadata-only PostgREST probe in an approved environment. Reject unexpected client-role access. Return redacted pass/fail findings and version only. Approval for DDL, rollback and future fixtures is separate.

### Rotation acceptance

Inventory all consumers in the credential table, including service replicas, secret stores and CI. The worker imports Group's Supabase client and separately validates GROUP_TO_LOCATION_GRPC_KEY. No separate worker database password was found in that code path. Confirm any deployment-only override with its owner. Pair Auth-to-Group with AUTH_TO_GROUP_GRPC_KEY, Media-to-Group with MEDIA_SERVICE_GRPC_KEY and Location-to-Group with LOCATION_SERVICE_GRPC_KEY. Group outbound uses independent GROUP_TO_AUTH_GRPC_KEY, GROUP_TO_MEDIA_GRPC_KEY and GROUP_TO_LOCATION_GRPC_KEY. Verify peer support before switching. Do not assume remote Media implements these controls.

After authorization, contain exposed versions immediately. Distribute replacements through the secret manager, remove conflicting aliases, cut over paired receivers and callers together and include the worker. Verify replacement access with least-privilege read checks, positive and negative TLS metadata tests and sanitized worker startup checks. Revoke exposed versions promptly and obtain provider revocation evidence plus controlled rejection checks. If coordinated replacement cannot be completed safely, isolate affected services. Never roll back secrets. No replacement is verified here.

## Phase 4 update (2026-12-26)

- **Staging manifest expanded from 39 → 40 paths:** `services/group-service/src/middleware/requestId.js` appeared mid-session (imported by `src/app.js`). Omitting it breaks clean-snapshot and Docker startup (`ERR_MODULE_NOT_FOUND`). Include it in **Commit 2** (after owner review of the Phase 4 hardening to `req.path` and `x-request-id` validation). Optional `docs/AGENT_HANDOVER.md` may be included in Commit 3 upon approval.
- **Secret scan finding (zero real secrets):** Scanned 39 paths against 26 local secret/project-ref values and 4 patterns — `0` real secret/JWT/key hits; `3` `TAILSCALE_IP` pattern hits (`docs/GROUP_RELEASE_REVIEW.md:46` and two excluded pre-existing lines in `docs/INTEGRATION.md:61,79`). Review whether to redact the Tailscale IPs on line 46 before committing.
- **Dev image & snapshot:** Phase 3 image `circleup-group-service:rc-32ab2163592272` (`sha256:c7ecc16d502eab24eb772504756d0925de7436975628ca6fcd44c3337f99418f`, Node `v22.24.0`) retained untouched. New Phase 4 dev image `circleup-group-service:rc-phase4dev2` (`sha256:85fa08a36a1de71d50f698da5b5aa6b66d6436bb01f52002bc642c0feb7de932`, snapshot SHA-256 `1f18bbb6029c7947bb2defc966a9962a990627c81149d38bb5c1e2207666ae2a`) passed `docker-smoke.mjs` (exit `0`).
- **Release status:** Blocked (`LIVEKIT_ENABLED=false`) pending revocation decision (Auth push + self-hosted `token_revocation` vs Cloud), absent-participant gap, log-redaction verification, `016` DB approval, peer alignment, and coordinated credential rotation.

## Phase 5 update (2026-12-26)

- **Secret scan (42 paths: 40 core + `AGENT_HANDOVER.md` + `AUTH_LIFECYCLE_NOTIFICATIONS.md` vs 31 local secret/ref values + 5 patterns):** `0` real secrets/keys/JWTs; `TAILSCALE_IP` hits at `docs/GROUP_RELEASE_REVIEW.md:46` (recommend replacing with `<GROUP_TAILSCALE_IP>:50052` / `<AUTH_TAILSCALE_IP>` before committing) and excluded pre-existing `docs/INTEGRATION.md:61,79`. `USER_PATH` hit in `docs/AGENT_HANDOVER.md:8` has now been replaced with `<REPO_ROOT>`; `docs/INTEGRATION.md:157,229,230` sit before the `git add -p` boundary and are excluded from Commit 3.
- **No Phase 5 Group source edits or Docker rebuilds:** Retained `rc-32ab2163592272` (`c7ecc16d502e`) and `rc-phase4dev2` (`85fa08a36a1d`). New Phase 5 finding: `livekit/livekit-server:v1.14.1` first-revocation `200` anomaly in Redis multi-node lab (Trials 2–5 enforced `401` and survived restarts; Trial 1 stayed `200`). Common `circleup-team-group-service-1` (`1.0.0`, `8047dd833338`) confirmed crash-looping (`Restarting (1)`) on conflicting `AUTH_TO_GROUP_GRPC_KEY` vs deprecated `AUTH_SERVICE_GRPC_KEY`.
- **Optional Commit 3 docs (if approved):** `docs/AGENT_HANDOVER.md`, `docs/AUTH_LIFECYCLE_NOTIFICATIONS.md`.

## Phase 6 update (2026-12-26)

- **Auth commit `7fabfc6` isolated:** Clean detached worktree created from `origin/feature/group-grpc-integration` (`f72e67a`; `origin/develop` `5f688d4` differs only in 5 Location `370dea6` files) containing the exact 40 core paths (+ 2 optional sanitized docs) with Phase 2+ hunk extraction on `DECISIONS.md`, `INTEGRATION.md`, `PROJECT_STATUS.md`, and `TASKS.md`. `7fabfc6` remains preserved in the main repo and absent from the release worktree.
- **Tailscale IP redaction completed:** Replaced the two Tailscale IP literals at line 46 with `<GROUP_TAILSCALE_IP>:50052` and `<AUTH_TAILSCALE_IP>`. Scoped 42-path secret scan found `0` real secrets/keys/JWTs/private keys (`6` remaining hits are pre-existing committed lines in `INTEGRATION.md:61,79,157,229,230` and `TASKS.md:36`, all outside Phase 2+ release hunks).
- **Clean release test verified:** `npm ci` (`128` pkgs, `0` vulnerabilities) and `73/73` Group-only tests passed inside the isolated release worktree (`DOTENV_CONFIG_PATH=NUL`, `LIVEKIT_ENABLED=false`).
- **LiveKit `v1.14.1` resolved:** `v1.14.1` is still `latest`. Both prior anomalies (Trial 1 `200` and absent-participant no-op) were root-caused and corrected (see [LIVEKIT_INTEGRATION.md](LIVEKIT_INTEGRATION.md)); real remaining gaps are the pre-notification blind window, same-second `revokeTokenTs === nbf` cutoff (`now + 1s` recommended), `leave` skipping `evict()` when absent, and signaling query-string logging. Keep `LIVEKIT_ENABLED=false`.
- **Auth container diagnosed (read-only):** `circleup-team-auth-user-service-1` (`4b3c0fddffe0`, `Restarting (1)`) fails with `ENOENT: ./certs/auth-service.key` because `docker-compose.yml` sets `AUTH_GRPC_ENABLED=true` while mounting only `circleup-ca.pem`.
- **Worker Supabase key mismatch noted:** `circleup-team-group-service-1` (`len:42`) and `circleup-team-location-cleanup-worker-1` (`len:41`) hold **different** `SUPABASE_SECRET_KEY` values (worker matches Media `len:41`); reconcile during coordinated rotation.

## Phase 7 update (2026-12-26)

- **Group-owned revocation fixes complete:** `services/group-service/src/calls/service.js` now uses `BigInt(nowSec() + 1)` with bounded legitimate-rejoin wait (`MAX_REJOIN_WAIT_MS = 2000`) + full re-authorization, concurrent `join`/`evict` check, unconditional `evict()` on `leave` (even when absent), `sync()` revocation of unauthorized disconnected unrevoked admissions, and `pendingRevocations` retry on `sweep()`. `demo/livekit.yaml` stale comment updated. `tests/calls.test.mjs` expanded (`20 → 30`; pre-fix `20/30` with 10 failures → post-fix **`30/30`**).
- **Final RC image:** `circleup-group-service:rc-p787976ec3` (`sha256:f4f4d5f9c3d4a4a688b8bd03d3d7cc085927933ab75a461df533e241a23f5ea3`, snapshot `87976ec300066255e9e4d3a7704b0ac444c4b9df9a6d437aca12aed9d437475a`, `82` files). Clean release regression **`83/83`**, `docker-smoke.mjs` **PASS** (both stop paths exit `0` within 30s), conflict/canary probes **PASS**. Retained `rc-32ab2163592272` and `rc-phase4dev2` untouched.
- **Staging manifest unchanged in path count (`40` core + `2` sanitized optional docs = `42`):** Commit 2 picks up the updated `service.js`, `calls.test.mjs`, and `demo/livekit.yaml`; Commit 3 picks up Phase 7 doc updates. `7fabfc6` remains excluded.
- **Commit-level buildability note:** Commit 1 (`8` files) is independently testable for gRPC hardening (`grpc-contract.test.mjs`), while Commit 2 (`23` files) completes `app.js`/`server.js`/`requestId.js`/`calls/` and the `83/83` suite; Commit 3 (`9` core + `2` optional) is docs-only.
