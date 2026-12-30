# Calling and Group verification, 2026-12-26

## Historical first phase (superseded by Phase 2 below)

Workspace HEAD f72e67a plus existing edits and this implementation. Node 22.20.0, livekit-server-sdk 2.21.0, livekit-client 2.26.3. Dev dependency machina 7.0.1 requests Node 22.22 or later. Use a compatible Node 22 release for development. Clean temporary production dependency installation passed with npm ci --offline --omit=dev --ignore-scripts. Dockerfile remains npm ci --omit=dev, USER node, REST 3002, gRPC 50052. No image build was performed.

## Automated checks

From the repository root with no local dotenv file loaded, use synthetic credentials supplied by the tests. On Windows PowerShell run

```powershell
$env:OPENSSL_EXE='C:\Program Files\Git\usr\bin\openssl.exe'
$env:DOTENV_CONFIG_PATH='NUL'
$env:LIVEKIT_ENABLED='false'
node --test services/group-service/tests/*.test.mjs services/media-service/tests/grpc-auth.test.mjs services/auth-user-service/tests/grpc-auth.test.mjs
```

84/84 passed without the optional archive. 85/85 passed with GROUP_TEST_AUTH_CLIENT pointing to the reviewed archived Auth 51ae400 client group.client.js with sibling group.proto, relative utils/errors.js and runtime dependencies. The additional test executed all six Auth to Group methods over real loopback TLS. Supabase, user verification and peer datasets were simulated. The local Media and Auth suites depend on pre-existing uncommitted files. These results do not describe remote Media readiness or reproduce the Auth developer's separate regression run.

- Existing 70 checks plus four gRPC additions covering batch overflow, wrong hostname and untrusted CA, expired deadline and status client projection. Outbound handlers use canonical request serializers and mock responses. Empty mock responses cannot prove production response contents.
- Ten calling tests cover settings, health compatibility, authentication, feature and role checks, grants, expiry, duplicate joins, competing starts with a fake reservation store, service outages, recovery, revocation, signature tampering, duplicates and delayed events.
- In-memory PGlite executed 016 with isolated schema, stub groups and simulated Supabase roles. Verified service-role insert, conflicting open call rejection, invalid transition rejection, activation, participant insert, group deletion retaining the cleanup record, ending, denial to authenticated role and ordered rollback. The first fixture omitted SELECT on groups and was corrected. No hosted SQL, PostgREST or concurrent database load test.
- Both Compose files passed docker compose config --quiet using placeholders. Docker Desktop engine unavailable. No container start or replacement.

## Native Windows LiveKit

Used the official Windows amd64 server 1.14.1 with release SHA-256 verification, ephemeral synthetic credentials, loopback UDP and two SDK clients in a temporary headless Chrome profile. From services/group-service set LIVEKIT_BIN and CHROME_BIN to trusted executable paths, leave 17880 and 17882 free and run `node demo/local-smoke.mjs`. Do not run concurrently with the Docker lab.

Initial browser attempts failed before ICE adjustments and track attachment. Final run passed room creation, two video grants through Group logic with injected state, two participants publishing two tracks each, received audio samples and decoded video frames in both directions, participant removal, room deletion and a separate voice room/grant/delete cycle. The SDK receiver verified actual room_started, participant_joined, participant_left and room_finished callbacks on an isolated HTTP listener. Express webhook behavior was tested separately. No voice-only stream or forbidden-track publication attempt was measured on the server.

Fake devices on one host do not measure physical microphones, camera quality, TURN, NAT traversal, cross-laptop connectivity, mobile browsers, deployment readiness or real-account revocation. The interactive demo was not driven end to end. Shared database tests, APISIX, production TLS/WSS, real Auth status authorization and real Supabase data remain unverified.

## Phase 2 final evidence

Node 22.20.0 on Windows, Git OpenSSL, Docker engine 29.10.1 Linux, Node 22.24.0 in Group, UID 1000. Server SDK 2.21.0, browser SDK 2.26.3 and LiveKit 1.14.1. npm audit reported zero findings across severities. Clean npm ci --omit=dev and Docker production installation passed. Use Node 22.22+ for development because of machina 7.0.1. No global upgrade or force fix.

Using the regression command above, 90 tests passed. Setting GROUP_TEST_AUTH_CLIENT to the isolated 51ae400 group.client.js and repeating yielded 91 passes. Both runs had zero failures, cancellations or skips. Tests include cancellation, TLS negatives, populated synthetic responses, upstream error sanitization, both roles and all feature combinations, admission/end race, outage and leave recovery, webhook serialization, cache and parser checks. Existing local cross-service tests depend on uncommitted work.

From the repo root set OPENSSL_EXE, LIVEKIT_BIN and CHROME_BIN to trusted binaries. Set DOTENV_CONFIG_PATH to NUL on Windows. Use free lab ports. Preload postgres:17-alpine and livekit/livekit-server:v1.14.1. Use a fresh phase2 tag in subsequent builds.

```powershell
node services/group-service/demo/local-smoke.mjs
node services/group-service/tests/postgres-smoke.mjs
docker build -t circleup-group-service:phase2-7de133c1 -f services/group-service/Dockerfile .
node services/group-service/tests/docker-smoke.mjs circleup-group-service:phase2-7de133c1
```

These scripts are independent scenarios outside the Node test counts.

### Browser and server

The real Group Express app, REST middleware, calling service, TLS status client, LiveKit room API, signed HTTP webhook handler and two Chrome SDK participants ran together. Supabase verification used an isolated opaque token provider. The TLS status server was synthetic. Membership, features and call repository were in memory. Node drove REST and Chrome handled media. The standalone UI was syntax checked, not manually certified.

MEMBER started voice and video. OWNER discovered the sessions. Both joined. NON_MEMBER discovery and join failed. MEMBER could leave without ending and could not terminate. OWNER ended, both browsers disconnected and rooms were absent. The feature matrix, duplicate starts, competing OWNER and MEMBER starts and all four signed callback types passed.

| Final run | Participant A | Participant B |
|---|---|---|
| Voice received audio samples | 966240 | 964800 |
| Voice received video frames | 0 | 0 |
| Video received audio samples | 22560 | 24000 |
| Video decoded frames | 5 | 4 |

The SDK normally rejects publication locally. The test-only browser instrumented its local preflight so two real AddTrack requests reached the isolated SFU with camera and screen-share sources. Screen frames came from a synthetic camera. The server emitted two permission-denied markers, both client promises timed out, each participant retained only a microphone and the peer subscribed to zero video tracks. No desktop capture or production grant change.

### Replay

The harness connected a participant, changed state, disconnected and retried the original 90-second grant. Final run saw no completed reconnect after leave, suspension, feature disable or termination. After membership removal the SDK briefly reported connected for about 21 ms before removal. Another connected-client run saw 21 ms after suspension. Earlier first-use attempts also briefly connected after leave and feature disable. These are local callback timing observations. No participant remained at the final check. Immediate revocation is unresolved. See [security limits](LIVEKIT_INTEGRATION.md).

### PostgreSQL and Docker

PostgreSQL 17.12 was an isolated choice. Hosted major unknown. A network-disabled container ran real migrations 001 through 014, catalog checks, clean 016 installation, rollback, populated upgrade without 015 and separate connections for both start/start and end/admission conflicts. Guards, duplicate participants, group deletion retaining the room and cleanup outbox, service-role grants, denied client access, transaction rollback and final rollback passed. Hosted Supabase and PostgREST remain untested.

The Docker lab verified non-root UID, ports, sensitive application filenames and environment names, health, disabled webhooks, authenticated TLS invalid-UUID rejection and real room create/delete from the Group container SDK on a unique Compose network. Group calling remained off. An initial Docker stop hit exit 137. After the bounded shutdown fix the forwarded TLS case used the gRPC timeout fallback and exited 0. A second normal start and stop reported graceful gRPC and REST completion and exit 0. One intermediate probe exited early and its resources were cleaned up. The final harness passed both stop paths.

Remaining work includes deployed status authorization, database approval, immediate revocation, gateway and transport logging controls, physical devices and cross-laptop tests.

## Final verification

The restricted sandbox runs had 37 passes and 53 failures out of 90, then 37 passes and 54 failures out of 91. Outside the sandbox the unchanged suites passed 90/90 and 91/91. After adding the failed-kick regression the same commands above passed 91/91 and 92/92 with archived Auth 51ae400 respectively. Zero failures, skips or cancellations in both final runs. The optional run includes the standard tests.

Repeated the native command above with verified 1.14.1 and synthetic Chrome devices. Voice audio samples were 965280 and 970080, zero video frames, two server denials and zero remote video tracks. Video audio samples were 24960 and 25440 with 6 and 3 decoded frames. Both flows disconnected both clients and verified four signed event types. Replay of the 90-second grant briefly connected after leave (22 ms), membership removal (21 ms) and suspension (21 ms). No completed reconnect observed after feature disable or end. No replay remained connected at the final check. These timings do not bound exposure.

Repeated the PostgreSQL command on 17.12. All isolated checks passed. Repeated the build and Docker commands above using circleup-group-service:phase2-bb12da after the fix. Both stop paths exited zero, with the forwarded connection using the bounded fallback. Removed both temporary image tags. Restricted Compose validated with placeholder configuration and config --quiet. npm.cmd audit --json reported zero vulnerabilities. No hosted operations.

## Phase 3

### Scope and commands

Local Windows Node 22.20.0, Git OpenSSL, server SDK 2.21.0, client 2.26.3, SHA-256 verified LiveKit 1.14.1, synthetic Chrome devices. Use the environment setup above. The [candidate manifest](GROUP_RELEASE_REVIEW.md#phase-3-candidate) defines the isolated source. Use fresh image tags for future builds.

```powershell
# From the source snapshot
Push-Location services/group-service
npm.cmd ci --omit=dev --no-audit --no-fund
npm.cmd ci --no-audit --no-fund
npm.cmd audit --json
Pop-Location
node --test services/group-service/tests/*.test.mjs
node services/group-service/demo/local-smoke.mjs
docker build --label "org.opencontainers.image.revision=5f688d4a302276a1c2dfc309906aab5da6c00c6b" --label "circleup.snapshot=$digest" -t $tag -f services/group-service/Dockerfile .
node services/group-service/tests/docker-smoke.mjs $tag
# Development workspace
node --test services/group-service/tests/*.test.mjs services/media-service/tests/grpc-auth.test.mjs services/auth-user-service/tests/grpc-auth.test.mjs
node services/group-service/tests/postgres-smoke.mjs
```

Repeat each node --test command with GROUP_TEST_AUTH_CLIENT pointing at the isolated 51ae400 client with its own relative proto and errors module and access to the snapshot dependencies. Never include this archive in the build.

| Suite | Pass / total | Failed | Skipped | Cancelled |
|---|---:|---:|---:|---:|
| Clean Group | 72/72 | 0 | 0 | 0 |
| Clean plus Auth archive | 73/73 | 0 | 0 | 0 |
| Development with local Auth and Media | 94/94 | 0 | 0 | 0 |
| Development plus Auth archive | 95/95 | 0 | 0 | 0 |

These are overlapping suites with real loopback TLS and HTTP, simulated peer business responses and isolated data. The initial partial snapshot passed 70/71 because the schema comparison test reads three committed service-local protos. Adding those files from develop resolved the omission without copying any working-tree peer code. Production and full clean installs passed, all 128 lock entries had integrity information and npm registry URLs, audit reported zero vulnerabilities. Use Node 22.22+ within the 22 line for machina 7.0.1. No global change.

The changed catalog supplement ran successfully on disposable PostgreSQL 17.12 with the existing SQL harness. Migration 016 is unchanged. No hosted checks. Docker engine 29.10.1 built the candidate with Node 22.24.0. Non-root user, port declarations, health, disabled webhooks, sensitive filename and image environment checks, authenticated TLS invalid-UUID rejection and real isolated LiveKit room create/delete passed. The prior synchronous docker stop blocked the same process hosting the gRPC client. With asynchronous stop the forwarded test reported the normal gRPC stop marker, and both exits were zero. The production force deadline remains.

### Browser observations

Actual Group REST, TLS status client, native SFU, signed webhooks and two Chrome SDK clients. Isolated opaque auth provider, synthetic Auth server and in-memory repository. The test-only harness delays hook forwarding by 2500 ms in the delayed cases and injects one RoomService failure in each recovery case. The original member sends no audio in replay trials. A second client publishes continuously. Inbound RTP audio sample counters are polled on both sides. Zero means no samples measured, including trials in which signaling failed. Very brief delivery can escape sampling. The probe waits for media permission before attempting microphone publication. No raw tokens are reported.

Before gated admission, a suspended participant using the original grant received 88,320 samples and the peer received 85,920 during delayed webhook delivery. This demonstrates actual unauthorized audio. In the clean candidate, voice received 964,800 samples each and no video. Camera and screen attempts reached the SFU and produced two denials with zero remote video tracks. Video received 24,000 and 28,800 samples and decoded 6 and 4 frames. Both clients disconnected and four signed lifecycle event types passed in each flow.

| Clean candidate replay | Signaling observation | Audio samples at retry / peer |
|---|---|---|
| Explicit leave, twice | One failed, one connected then removed | 0 / 0 |
| Removed membership | Connected then removed | 0 / 0 |
| Removed then rejoined with new generation and new REST admission | Failed | 0 / 0 |
| Suspension | Connected then removed | 0 / 0 |
| Deleted account | Failed | 0 / 0 |
| Voice disabled or video disabled | Both failed | 0 / 0 |
| Owner end or group deletion | Both failed | 0 / 0 |
| Auth unavailable | Failed, fresh REST returned 503 | 0 / 0 |
| Delayed suspension, original grant | Connected then removed | 0 / 0 |
| Delayed suspension, SDK-refreshed credential | Connected, published then removed | **87,360 / 76,800** |
| Failed removal or room deletion | Both returned 503 then recovered through reconciliation | 0 / 0 |
| Authorized duplicate identity | Replaced original, SDK signal reconnect also observed | 196,800 / 191,040 |

The refreshed credential was observed in memory only through the test SDK engine event. The clean run reproduces unauthorized two-way audio even though the participant was later removed. Do not enable production calling.

### Expiration and final checks

The clean browser command exited zero with two SFU source denials. The original authorized participant remained connected after the 60-second TTL. After waiting 63 seconds from successful admission, disconnecting and retrying, the original grant was accepted and authorized media flowed (235,200 retry and 228,480 peer received audio samples). A subsequent retry after an additional 65-second wait failed with no samples. This is a nominal-expiration test with an otherwise authorized account, not a revocation guarantee or a measurement of the server's exact clock tolerance. The earlier diagnostic run failed an assumption that the first retry must be rejected. The final probe records that retry and requires rejection at the later check.

The retained image was inspected after cleanup. The release-path scan covered 39 proposed paths plus the pre-existing read-only audit. No credential patterns or unexpected artifacts matched. The exact initial status paths were preserved, with an empty index. Pattern scans cannot certify that a credential is absent.

## Phase 4 verification (2026-12-26)

Implemented `revokeTokenTs` in `services/group-service/src/calls/service.js` `evict()`, enabled `token_revocation` in `demo/livekit.yaml`, added a `revokeTokenTs` regression test in `tests/calls.test.mjs`, and hardened mid-session `src/middleware/requestId.js` (`req.path` instead of `req.originalUrl` + strict `x-request-id` regex).

| Check | Result | Notes |
|---|---|---|
| Development regression (Group + local Auth/Media) | **95/95 pass** (`0` fail/cancel/skip) | Executed in Phase 4 (`DOTENV_CONFIG_PATH=NUL`, `LIVEKIT_ENABLED=false`) |
| Development regression + archived Auth `51ae400` client | **96/96 pass** (`0` fail/cancel/skip) | Executed in Phase 4 (after `requestId.js` hardening) |
| Clean snapshot Group-only (`1f18bbb6...`, 86 files incl. `requestId.js`) | **73/73 pass** (`0` fail/cancel/skip) | Initial 39-path snapshot failed 3 tests (`ERR_MODULE_NOT_FOUND: requestId.js`); adding `requestId.js` resolved all 3 |
| Clean snapshot Group + archived Auth `51ae400` client | **74/74 pass** (`0` fail/cancel/skip) | Zero teammate edits copied |
| `npm.cmd audit --json` (`services/group-service`) | **0 vulnerabilities** (116 prod, 13 dev, 128 total) | Verified `machina 7.0.1` requires Node `>=22.22` (local `v22.20.0`, Docker `v22.24.0`) |
| Docker `circleup-group-service:rc-phase4dev2` (`85fa08a36a1d`) | **PASS** (`docker-smoke.mjs` exit `0`) | Non-root, health `200`, disabled webhooks `404`, TLS `INVALID_ARGUMENT`, LiveKit room create/delete, graceful shutdown exit `0`; retained Phase 3 `rc-32ab2163592272` (`c7ecc16d502e`) untouched |
| Empirical `livekit/livekit-server:v1.14.1` `token_revocation` + `service.js` | **Partial mitigation confirmed** | `preSweepOriginal=200`, `preSweepRefreshed=200`, `postSweepOriginal=401 invalid token: revoked`, `postSweepRefreshed=401 invalid token: revoked`, `postRejoin(+1.1s)=200`; absent-participant `RemoveParticipant` silently returned `200` (~68 µs) with no revocation stored |
| `git diff --check` | **Exit 0** | — |
| Native Chrome WebRTC RTP & PostgreSQL 17.12 `016` | **Not rerun in Phase 4** | `LIVEKIT_BIN` absent on host; `016_group_calls.sql` unchanged from Phase 3 |

## Phase 5 verification (2026-12-26)

| Check | Result | Layer / Notes |
|---|---|---|
| Dev regression (Group + local Auth/Media) | **95/95 pass** (`0` fail/cancel/skip) | Automated loopback TLS/HTTP; Phase 4 edits verified intact |
| Multi-node LiveKit `v1.14.1` + `redis:7-alpine` AOF (5-trial & restart runs) | **Trials 2–5: `401/401`** across Node A, Node B, Node A restart, and Redis AOF restart; **Trial 1: `200/200` anomaly** even with Redis key stored and `nbf=now-120` | Actual Docker LiveKit + Redis (no browser RTP) |
| Absent participant with Redis | **`200:success` no-op** on Node A & B (no Redis key written) | Actual Docker LiveKit + Redis |
| Signaling canary (`info` LiveKit + `requestId.js`) | **0 hits** raw/encoded in LiveKit `info` logs (`secret_hits=0`) and **0 hits** in `requestId.js` (HTTP query + direct CRLF header) | Isolated log sink test |
| Mock Auth→Group lifecycle notification prototype | First accepted, duplicate `duplicate=true`, out-of-order `stale=true`, Auth outage `accepted=false` (`join`→`503`), removed `403`, rejoin changed generation | In-memory mock prototype (not implemented in production) |
| `git diff --check` | **Exit 0** | — |
| Clean snapshot / Docker RC rebuild / Chrome RTP / PostgreSQL `016` | **Not rerun in Phase 5** | No Group source code changed after Phase 4 (`rc-32ab2163592272` and `rc-phase4dev2` retained untouched) |

## Phase 6 verification (2026-12-26)

| Check | Result | Layer / Notes |
|---|---|---|
| Clean Group release worktree (`origin/feature/group-grpc-integration` @ `f72e67a`, 40 core + 2 optional docs, zero `7fabfc6`/Auth/Media/Location changes) | **73/73 pass** (`0` fail/cancel/skip), `npm ci` (`128` pkgs, `0` vulns) | Isolated worktree (`DOTENV_CONFIG_PATH=NUL`, `LIVEKIT_ENABLED=false`) |
| LiveKit `v1.14.1` `SDK_NOTBEFORE_PROPERTY_CHECK` | **`AccessToken.notBefore` ignored** (`actualClaims.nbf === now`, not `now - 10`) | Explains Phase 5 Trial 1 `200/200` artifact |
| LiveKit `v1.14.1` + Redis AOF **fresh cluster Trial 1** (real JWT `nbf = now - 10` / `now - 5`, connected) | **`401:invalid token: revoked`** on **both** Node A and Node B (orig & refreshed) | Live Docker LiveKit + Redis |
| LiveKit `v1.14.1` + Redis AOF **same-second boundary & absent participant** (3-arg SDK `removeParticipant(room, id, { revokeTokenTs })`) | `nbf = ts - 1`: **`401/401`**; `nbf = ts`: **`200/200`**; `nbf = ts + 1`: **`200/200`**; Redis key written (`ts + 60`) | Proves absent-participant revocation works with explicit `revokeTokenTs` and confirms strict `>` same-second gap |
| LiveKit `v1.14.1` **absent participant without `revokeTokenTs`** | Returned `"participant does not exist"`, **still wrote** Redis key (`ts`) | Live Docker LiveKit + Redis |
| LiveKit `v1.14.1` **default SDK token same-second** (`jwt4_nbf === ts4`) | **`200/200`** on Node A and Node B | Confirms real production edge case (`now + 1s` cutoff recommended) |
| External recovery Compose (`compose.recovery.yaml` + placeholder env template) | `config --quiet` **exit 0**; effective JSON: `127.0.0.1:3002`, `127.0.0.1:50052`, `user: node`, `read_only`, `AUTH_TO_GROUP_GRPC_KEY` only, `LIVEKIT_ENABLED=false` | Config validation only (no common container touched) |
| Isolated recovery container (`rc-phase4dev2`, synthetic keys/certs, `--read-only`) | Conflict exit `1` (`true`), `/health` `200`, bad `x-request-id` → `missing-request-id`, canary query hits `false`, webhook `404`, gRPC good key `INVALID_ARGUMENT` (3) pre-DB, bad key `UNAUTHENTICATED` (16), `docker stop -t 10` exit `137` (exceeded 10s stop timeout; `compose.recovery.yaml` uses `stop_grace_period: 30s`) | Isolated Docker container |
| Scoped 42-path secret scan | **`0` real secrets/keys/JWTs/private keys** (`6` pre-existing committed hits in `INTEGRATION.md`/`TASKS.md` outside Phase 2+ diff hunks; `GROUP_RELEASE_REVIEW.md:46` Tailscale IPs redacted) | Automated pattern + local-secret scan |
| Native Chrome WebRTC RTP & shared DB `015`/`016` | **Not rerun / unapplied** | Chrome exists locally, `LIVEKIT_BIN` absent (no unverified binary downloaded) |

## Phase 7 verification (2026-12-26)

| Check | Result | Layer / Notes |
|---|---|---|
| Pre-fix TDD check (`calls.test.mjs` vs Phase 6 `service.js`) | **20 pass / 10 fail** | Updated `+1s` cutoff test + 9 new Phase 7 revocation tests failed against unpatched code |
| Post-fix `calls.test.mjs` (main workspace) | **30/30 pass** (`0` fail/cancel/skip) | Deterministic injectable clock covering same-second, pre-revocation, bounded rejoin wait, absent `leave`, repeated `leave`, failed absent `leave` retry, concurrent `join`/`evict`, removal+rejoin, suspension reconciliation, and role permissions |
| Clean release worktree (`f72e67a`, 42 paths) Group-only suite | **83/83 pass** (`0` fail/cancel/skip) | Includes `grpc-contract`, `grpc-keys`, `rest-auth`, `group-hardening`, `calls` (`DOTENV_CONFIG_PATH=NUL`, `LIVEKIT_ENABLED=false`) |
| LiveKit `v1.14.1` + `redis:7-alpine` AOF Phase 7 matrix | **All `401/401` across Node A/B & restarts** | Same-second `orig` & `refr` (`nbf = T`, `cutoff = T+1`): **`401/401`**; fresh rejoin at `T+1`: **`200/200`** (old still `401`); absent same-second + repeated monotonic cutoff (`redis2a === redis2b`): **`401/401`**; survived Node A restart & Redis AOF restart |
| Docker `circleup-group-service:rc-p787976ec3` (`sha256:f4f4d5f9c3d4...`, snapshot `87976ec3...`, `82` files) | **`docker-smoke.mjs` PASS (exit `0`)** + recovery probe PASS | Non-root `node`, zero embedded secrets/tests/demo/migrations, `/health` `200`, webhook `404`, TLS `INVALID_ARGUMENT`, LiveKit room create/delete, conflict exit `1`, bad `x-request-id` sanitized, canary hits `false`, `docker stop -t 30` **exit `0`** (both stop paths); `rc-32ab2163592272` & `rc-phase4dev2` untouched |
| Chrome WebRTC on Docker Desktop Windows LiveKit `v1.14.1` + Redis | **Signaling/webhooks PASS; ICE PC blocked by Docker Desktop NAT** | Both `use_ice_lite: true` (UDP/TCP) and `use_ice_lite: false` (`ips.includes: 127.0.0.1/32` + ICE-TCP `27881`) passed REST `join` (`200`), signed webhooks (`room_started`, `participant_connection_aborted`, `room_finished`), and `freshRejoin` (`200`/`200`), but Chrome failed with `ConnectionError: could not establish pc connection` (`audio: [0,0]`, `video: [0,0]`). Native Windows `LIVEKIT_BIN` absent; no RTP replay pass claimed |
| Recovery Compose (`compose.recovery.yaml`) updated to `rc-p787976ec3` | `config --quiet` **exit `0`** | Placeholder env only; common stack untouched |

## Phase 7 live deployment verification (2026-12-29)

| Check | Result | Notes |
|---|---|---|
| LiveKit `v1.14.1` + `redis:7-alpine` AOF (`compose.livekit.yaml`) | **Healthy** (`7688acf8ca48`, `7c8485b03adf`) | Internal-only Redis, loopback-only LiveKit `17880/17881`, `config --quiet` exit `0` |
| Revocation & restart persistence (live Docker) | **`401/401` across restarts** | Same-second `nbf=T`/`cutoff=T+1`: `401`; rejoin `T+1`: `200`; absent: `401`; `2` Redis keys survived Redis + LiveKit restart (`401`/`401`); `exp - 120s`: `401 token is expired`; `0` canary/secret/`access_token=` log hits |
| Two-user desktop Chrome **voice** (ICE-TCP `17881`) | **PASS** | `audio: [15840, 19200]`, `video: [0, 0]`, `muteToggled: true`, `reconnected: true`, `memberLeftCleanly: true`, `wrongRoomRejected: true`, `room_deleted: true` |
| Two-user desktop Chrome **video** (ICE-TCP `17881`) | **PASS** | `audio: [30240, 34080]`, `video: [8, 12]`, `muteToggled: true`, `camToggled: true`, `reconnected: true`, `memberLeftCleanly: true`, `wrongRoomRejected: true`, `room_deleted: true` |
| Desktop → Android 15 emulator Chrome `124.0.0` | **Signaling PASS; ICE media blocked** | Reached LiveKit signaling via `adb reverse tcp:17880`; `ConnectionError: could not establish pc connection` (`127.0.0.1:17881` loopback candidate restricted on Android emulator) |
| Group calls + local lifecycle (`calls.test.mjs`, `account-lifecycle.test.mjs`) | **33/33 pass** | Includes `requestId.js` canary log-redaction test |
| Member frontend (`LiveKitCallModal.jsx`, `livekit-client@2.26.3`) | **Lint `0`, tests `10/10`, build `exit 0`** | Memory-only tokens; chunk-size warning only |
| Group migration `016_group_calls.sql` | **PG18 rehearsal + shared apply PASS** | `LIVEKIT_ENABLED=false` retained on shared Group; `VIDEO_CALLS=f` untouched |

## Phase 7.1 authenticated CircleUp calling verification (2026-12-29)

| Check | Result | Notes |
|---|---|---|
| Group `017` & Auth `003` PG18 rehearsals | **`GROUP_017_REHEARSAL_OK`, `AUTH_003_REHEARSAL_OK`** | Idempotency, monotonic version, stale protection, triggers, leases, RLS, grants, rollback SQL passed; **only Group `017` applied** to shared DB |
| `livekit-wss` proxy (`f83a9681ec67`, `wss://localhost:17443`) | **PASS** (`TLSv1.3`, `healthy`) | `SAN: DNS:localhost, IP Address:127.0.0.1`; untrusted store (`UNABLE_TO_VERIFY_LEAF_SIGNATURE`) & wrong hostname (`ERR_TLS_CERT_ALTNAME_INVALID`) rejected; canary WS upgrade `401`; `0` leaks |
| Live gRPC authz (`CheckUserStatus`, `NotifyAccountLifecycle`) | **PASS** | `G2A CheckUserStatus`: `{exists:true, active:true}` (`code 0`); `A2G` malformed `event_id`: `INVALID_ARGUMENT (3)` / bad key `UNAUTHENTICATED (16)`; `M2G`: `PERMISSION_DENIED (7)` |
| Group REST authz gates | **PASS** | Unauth `401`; unrelated `398a0d95-...` (`VOICE_CALLS=t` in DB) denied `403 "Calling disabled"` on `/active` and `POST /calls` |
| Authenticated desktop Chrome **voice** (`faa65fde-...`, SPKI-pinned) | **PASS** | `wss://localhost:17443`, `ttl=60`, initial `false`→webhook-upgraded `true`, `audioBytes: 17641/36122`, `videoFrames: 0/0`, mic toggle, leave `200`, member end `403`, rejoin `200`, owner end `200` |
| Authenticated desktop Chrome **video** (`b11e9635-...`, SPKI-pinned) | **PASS** | `wss://localhost:17443`, `ttl=60`, initial `false`→webhook-upgraded `true`, `audioBytes: 12198/36650`, `videoFrames: 54/61`, mic/cam toggles, leave `200`, member end `403`, rejoin `200`, owner end `200` |
| Signed webhooks, log redaction & DB state | **PASS** | `42` webhooks `204`, `0` `404`; `0` token snippet/`access_token=` leaks across Group/Auth/`livekit-wss`/LiveKit; `activeSessions=0`, `4/4` participant rows `connected=f, revoked=t`, `lifecycleCount=0` |
| Android 15 emulator WebRTC ICE | **BLOCKED (approval gate)** | Loopback `127.0.0.1:17881` cannot carry emulator ICE media; requires LAN/firewall/TURN approval + Android User CA trust |
| Group/Auth/Frontend suites | **PASS (with pre-existing Windows-path note)** | Group `92/92` runnable (`calls`, `account-lifecycle`, `grpc-contract`, `grpc-keys`, `rest-auth`, `group-hardening`, `storage-report`); Auth `lifecycle-outbox` `3/3`; 2 Group + 5 Auth older files hit pre-existing raw Windows-path `ERR_UNSUPPORTED_ESM_URL_SCHEME` (or absent `services/auth-user-service/certs`); Member frontend `lint=0`, `test=10/10`, `build=0`; `git diff --check` exit `0` |


## Phase 9.3 emulator transport, 2026-12-29

Android emulator Chrome reported secure TLS 1.3 at localhost port 17443. Seven ADB reverses were present. A temporary host receiver got an emulator datagram at 192.168.225.1 UDP 17882. VMnet8 NAT used 192.168.225.0/24. No VMware guest process, inbound NAT mapping or Windows port proxy was observed. IPv4 forwarding and weak host receive were disabled. Firewall profiles remained enabled with inbound blocking and broad Docker Public exceptions. Trusted guest access remains possible.

LiveKit v1.14.1 alone was recreated with --no-deps. The mux used node_ip 192.168.225.1, use_external_ip false, enable_loopback_candidate true, tcp_port 17881 and udp_port 17882 with both range fields omitted. Windows confirmed only loopback and VMnet8 media listeners. HTTP and WSS stayed on loopback. Redis and gRPC remained unpublished.

Two isolated SDK identities used WSS. Final simultaneous getStats samples follow.

| Browser | UDP 17882 requests / responses | TCP 17881 requests / responses | ICE | DTLS |
| --- | --- | --- | --- | --- |
| Desktop Chrome | 79 / 0 | 77 / 0 | checking | new |
| Android Chrome | 78 / 0 | 75 / 0 | checking | new |

Both received 192.168.225.1 candidates. Neither selected a pair. No incoming tracks or inbound RTP samples were available for bytes, frame counts, loss or jitter. No authenticated app calls, permissions, toggles, rejoin, recovery or role enforcement passed verification. Android camera and microphone permissions were at prompt. No native or physical phone test.

Rollback restored the saved runtime and loopback-only UDP. The desktop two-tab retest saw dynamic UDP ports and TCP 17881 with no ICE responses. Desktop media remains unverified. To repeat rollback from the workspace with no rooms active, use the private local backup and override below. Keep the mounted before.yaml file in place.

```powershell
docker compose -p circleup-livekit -f compose.livekit.yaml -f .env.p93/rollback.yaml up -d --no-deps --force-recreate --pull never livekit
```

Final ListRooms count was zero. The approved group had zero non-ended sessions, one owner and one member whose joins predated testing. No membership writes were issued. Five health checks returned 200 including Auth /api/auth/test. Both Redis instances healthy, ten containers running, nine unrelated IDs preserved. No TURN or firewall changes.


## Phase 9.3.1 desktop recovery and Android isolation

**Desktop isolated transport passed. Android and authenticated CircleUp calls remain pending.** This supersedes the Phase 9.3 rollback instructions for desktop recovery.

Phase 7 evidence recorded loopback TCP publication. The 9.3 before.yaml backup retained node_ip 192.168.225.1 and published loopback UDP 17882 without a fixed UDP listener. The restored desktop runtime matches the checked-in RTC fields and documented publications. It retains the current webhook and authenticated Redis configuration. The historical image digest was unavailable for comparison. The current v1.14.1 image digest is sha256:d5156d09b1053fd51a11d4cb568031185813044ea6a93a19363705fa270b1b3c and its arguments are --config /etc/livekit.yaml.

- node_ip 127.0.0.1, enable_loopback_candidate true, use_external_ip false, use_ice_lite false, tcp_port 17881, both range endpoints zero, udp_port and force_tcp absent.
- Only loopback 17880 to 7880 and 17881 to 17881 TCP published by LiveKit. WSS remains on localhost 17443. Zero range endpoints did not disable dynamic ICE UDP. No UDP range published.
- The first desktop test without pre-granted fake media failed. With fake-device permissions granted before connecting, two Chrome tabs connected via trusted WSS and received generated media. The final run enabled synthetic playback and kept background tabs rendering. No camera or microphone hardware was used. The app requests media after connection, so first-use permission behavior still needs an authenticated test. Preserve server admission checks before publishing.
- Both selected host to peer-reflexive UDP, remote ports 56766 and 61415. ICE and DTLS connected. No established TCP media sockets at sampling. The historical TCP-only interpretation is unsupported by this run.

| Final inbound sample at 11.972 seconds | Desktop A | Desktop B |
| --- | ---: | ---: |
| Voice stage audio bytes at 6.416 seconds | 69322 | 73027 |
| Cumulative audio bytes / packets | 137988 / 560 | 141693 / 575 |
| Video bytes / packets | 7640 / 64 | 7667 / 64 |
| Frames received / decoded | 64 / 64 | 64 / 64 |
| Audio / video jitter in ms | 1 / 6 | 1 / 6 |
| Reported loss | 0 | 0 |

Both synthetic audio and video tracks muted and resumed. The test added video to an existing voice room. These were SDK probes only.

### Android path evidence

- Both Windows TCP bindings produced established container sockets in separate connection probes. The VMnet8 mux test showed UDP 17882 listeners on container loopback and eth0. Container UDP receive counts rose 32 to 45 to 58 to 63 after 13 Windows loopback, 13 VMnet8 and five emulator shell datagrams. No listener or port conflicts observed.
- Android Chrome 124 received the VMnet8 candidate. In an Android-only room, 139 browser ICE requests and zero responses coincided with unchanged emulator IPv4 UDP OutDatagrams 5740 and container InDatagrams 79. One shell control increased the emulator count to 5741. This localizes the observed failure before normal guest IPv4 UDP transmission. It does not identify the Chrome policy or socket error. There is no evidence of LiveKit rejecting those checks or losing replies.
- Test-only 10.0.2.2 substitution failed. TCP-only candidate filtering stayed waiting. Temporary ADB TCP reverse reached an established socket but no selected pair. Mapping removed. No packet capture, firewall changes or TURN deployment.
- Next, with approval, compare Android Chrome microphone permission before ICE against the prompt state using generated tracks and identical counters. If direct checks still fail, evaluate a private TURN/TLS listener over emulator ADB reverse with a trusted hostname, short-lived credentials and relay access limited to the LiveKit network. Require separate approval and verify relay selection, DTLS and inbound media before any rollout.

All temporary rooms removed. Approved group has zero non-ended sessions and the existing owner and member. All five REST checks returned 200, both Redis containers healthy, ten running, nine unrelated IDs unchanged. The ignored .env.test-fixtures file was absent. No shared account or membership changes.

To recover this desktop configuration with zero active rooms, retain the ignored local files and run from CircleUp-Team.

```powershell
docker compose -p circleup-livekit -f compose.livekit.yaml -f .env.p93/desktop.yaml up -d --no-deps --force-recreate --pull never livekit
```

## Phase 9.3.1 permission comparison and bidirectional Android PASS (2026-12-30)

After host/Docker Desktop restart and clean `CircleUp_Test_Device` cold boot (`Chrome Mobile 124.0.6367.219`, `wlan0=10.0.2.16/24`, `7` `adb reverse` mappings incl. `17443`), all `10` containers recovered automatically with LiveKit (`4ae2e4f7b1be`) running `.env.p93/runtime.yaml` mux (`192.168.225.1:17882/udp`, `192.168.225.1:17881/tcp`, and loopback; zero TURN, zero firewall changes, zero LiveKit recreations). Strictly synthetic `AudioContext` + `<canvas>` tracks were used on Android (zero `getUserMedia()`, zero real mic/cam capture).

| Run | Android `RECORD_AUDIO` | Android UDP Out Δ | LiveKit UDP In Δ | ICE / DTLS | Android Inbound (Audio B / Video Frames) | Desktop Inbound (Audio B / Video Frames) | Toggles |
| --- | --- | ---: | ---: | --- | --- | --- | --- |
| Prior night baseline (2026-12-29) | `granted=false` (`prompt`) | `0` (`5740→5740`) | `0` (`79→79`) | `checking` / `new` | `0 / 0` | `0 / 0` | — |
| `before_perm` | `granted=false` (`prompt`) | `+82` | `+4,790` | `connected` / `connected` | `67,110 / 43` | *(timing race)* | — |
| `before_perm_bidir` | `granted=false` (`prompt`) | `+275` | `+5,524` | `connected` / `connected` | `50,378 / 13` (`loss=0`) | `0 / 0` *(un-gestured `AudioContext`)* | `true / true` |
| `after_perm_gestured` | `granted=true` (`allow` temp) | `+457` | `+13,991` | `connected` / `connected` | `47,047 / 61` (`loss=0`) | `selectedPair.bytesReceived=42,893` *(Android pub `36,424`+`5,807` B)* | `true / true` |
| `bidir_clean_final` | `granted=false` (restored) | `+815` | `+5,728` | `connected` / `connected` | **`107,165 / 69`** (`21ms`, `loss=0`) | **`95,951 / 8`** (`29ms`, `loss=0`) | `true / true` |
| `desktop_regression` (2× Desktop) | N/A | N/A | `+626` | `connected` / `connected` | Desktop B: `5,384 / 10` (`loss=0`) | Desktop A: `5,473 / 14` (`loss=0`) | `true / true` |

- **Selected Android candidate pair (`bidir_clean_final`)**: `udp 172.20.0.1:40321 <-> udp 192.168.225.1:17882` (`req=11, res=11`, `bytesSent=132,096`, `bytesReceived=894,659`); `wssTrusted=true` (TLS 1.3 via Android User CA store, zero bypass).
- **Finding**: OS `RECORD_AUDIO` permission was **not** the cause of the prior-night `0`-UDP transmission failure — identical connectivity succeeded with `granted=false` after clean Docker Desktop + emulator restart. (Earlier un-gestured `after_perm_bidir` hit an `await ac.resume()` deadlock, fixed by adding a tap button.) `RECORD_AUDIO` was immediately restored (`granted=false`, `Uid mode: ignore`; note harmless package-level `allow` line overridden by `Uid mode: ignore`).
- **Final baseline**: `10/10` containers `running` (`9/9` healthy; `messaging-service` `restarts=2` post-host-restart, now healthy `/ready` `200`), `ALL_9_PRESERVED=True`, both Redis `NOAUTH`, `ACTIVE_ROOMS=0`, `open_calls=0`, `total_calls=3`, `fixture_members=2`, `0` secret hits, `git diff --check` `0`. Pre-existing DB delta observed prior to Phase 9.3.1: `profiles=20`, `convs=4`, `msgs=7` (zero DB writes by this test). `.env.p93/desktop.yaml` remains preserved as the instant loopback-only desktop rollback baseline.
- **Not yet tested**: Authenticated CircleUp Member App calling UI/authorization flow (awaiting private manual login; `.env.test-fixtures` absent), physical Android phone, and native APK. **TURN is NOT required** for emulator testing.

## Phase 9.3.2 authenticated Member App UI acceptance (2026-12-30)

**Desktop Chrome ↔ Android 15 emulator Chrome 124 authenticated calling PASSED on the real CircleUp Member App React UI** ([LiveKitCallModal.jsx](../frontend/member-app/src/components/LiveKitCallModal.jsx) + [ChatWindow.jsx](../frontend/member-app/src/features/chats/components/ChatWindow.jsx)), separately from the isolated SDK transport runs above.

- **Participants & scope**: Owner A (`e751676b-c71e-465c-8ade-08f80cb1d761`) on Windows headless Chrome (`--use-fake-device-for-media-stream`, zero SPKI/TLS bypass) ↔ Member B (`f4d93f63-cd16-4a72-85f2-9cd67750ad91`) on `CircleUp_Test_Device` Android 15 Chrome `124.0.6367.219` (emulated rear camera + `-no-audio` emulator, zero host mic/cam capture). Approved fixture group `b2bca04b-142d-4e59-a807-1a51cd5ba88b` (`CU-3eee1c1c-e0f7-4edf-87c4-c1ae80ff2a4b`). Unrelated group `398a0d95-ab1d-4d0a-9c03-145a81f16613` remained denied (`403`). Temporary Supabase sessions minted strictly for the two verified fixture IDs (no password reset, no token output). Temporary Android Chrome `CAMERA` + `RECORD_AUDIO` granted only during test runs and restored immediately afterward (`granted=false`, `Uid mode: ignore`).
- **Pre-fix defects caught by Run 1 (`task-2135`) & fixed in `LiveKitCallModal.jsx`**:
  1. Android remote `<audio>` autoplay blocked (`audioEls=1, audioPaused=1`) because `room.startAudio()` / `AudioPlaybackStatusChanged` was absent — added `room.startAudio()`, `audioEl.play().catch()`, and `"Enable Audio"` fallback button.
  2. `RoomEvent.Disconnected` set `phase="ended"` without clearing `session` / calling `onCallStateChanged(null)`, leaving a stale `"Join Active Call"` button on Member B after Owner A ended the call — cleared session state cleanly on disconnect.
  3. Concurrent `activateMediaIfPermitted` race + button/participant state drift (white Mic/Cam ON buttons shown above red MicOff/CamOff icons) — added `mediaActivating` guard, subscribed `LocalTrackPublished`/`LocalTrackUnpublished`, and derived `micEnabled`/`camEnabled` from `room.localParticipant` inside `syncParticipants` (plus surfaced `err.name` in `mediaNotice`).
- **Run 2 final UI acceptance (`task-2183`, post-fix, zero live config/container changes)**:

| Flow | Voice (`ad30eeb8-...`, Owner started) | Video (`4f6726b4-...`, Member started) |
| --- | --- | --- |
| UI start / join / connected | Owner & Member `connected`, `2` participants, `"Enable Audio"` tapped on Android | Member started (`Start Video Call`), Owner joined (`Join Active Call`), `2` participants |
| Audio autoplay state | Desktop `audioPaused=0`, Android `audioPaused=0` | Desktop `audioPaused=0`, Android `audioPaused=0` |
| Desktop inbound RTP | **`6,431 B`** (`42` pkts, `11ms` jitter) | **`21,386 B`** audio (`212` pkts), **`10,716 B`** video (`10` decoded frames, `loss=0`) |
| Android inbound RTP | **`65,004 B`** (`341` pkts, `6ms` jitter) | **`250,613 B`** audio (`1,333` pkts, `25ms` jitter), **`788,582 B`** video (`92` decoded frames, `loss=0`) |
| Visual UI verification | Clean modal state | Both peer & local live video tiles rendered on Desktop & Android (`p932_desk_video_v2.png`, `p932_emu_video_v2.png`) |
| Mic / Cam UI toggles | `aMuted/Unmuted=true`, `bMuted/Unmuted=true` | `aCamOff/On=true`, `bCamOff/On=true`, `aMicOff/On=true`, `bMicOff/On=true` |
| Authorization checks | Unauth active/join `401`, wrong-group active/join `403`, Member `End for All` absent + REST `403` | Member `End for All` absent + REST `403` |
| Leave / Rejoin / End | Member left (call stayed `active`), rejoined, Owner `End for All` → `404`, Member modal showed `"Call ended"` + `"Start Voice Call"` (no stale join) | Member left (`active`), rejoined, Owner `End for All` (finalizing at `+2.5s` poll, `dbPost.open_calls=0` immediately after) |

- **Caveats & hygiene**:
  - Android Chrome console emitted benign DataChannel `User-Initiated Abort` close messages on teardown; `0` JS exceptions on both sides, `0` Desktop console errors.
  - `ACTIVE_ROOMS=0`, `open_calls=0`, `recent_still_connected=0`, `total_calls=3→7` (all `ended`; 2 calls in Run 1 + 2 in Run 2), `fixture_members=2`, `profiles=21` (pre-existing external account `fe3e3021-...` created `2026-12-30T03:23:16Z`), `convs=4`, `outbox_done=4`, `outbox_open=0`.
  - Token leak scan across LiveKit, `livekit-wss`, and Group logs (last 15m): `0` hits each. Both Redis instances return `NOAUTH`.
  - **Regressions**: `frontend/member-app` `npm test` `10/10`, `npm run lint` `0` errors/`0` warnings, Group `calls.test.mjs` `31/31`, `git diff --check` `0`, `phase9_secret_scan.mjs` `0` hits.
  - **Not yet tested / open**: Physical Android phone, native APK, real physical mic/cam acoustics/echo, automated deleted-user `group_members` cleanup, Supavisor internal hop TLS (`pg_stat_ssl=f`), and legacy Location `NULL` rows (`4` live + `2` pins). Keep **`CU-09` = `Done`** and **`CU-16` = `None`**.
