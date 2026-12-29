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
