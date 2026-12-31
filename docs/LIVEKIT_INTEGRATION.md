# Group voice and video integration

Disabled by default. See [HTTP contracts](LIVEKIT_API_CONTRACTS.md), [test evidence](LIVEKIT_TEST_REPORT.md), [peer audit](INTEGRATION.md) and ADR-014 in [decisions](DECISIONS.md).

```mermaid
flowchart LR
 UI[Member client] -->|HTTPS bearer| Gateway[APISIX]
 Gateway -->|REST| G[Group]
 G -->|verify user| S[Supabase Auth]
 G -->|TLS CheckUserStatus| A[Auth service]
 G -->|membership, flags, sessions| DB[(group_service)]
 G -->|signed RoomService| L[LiveKit]
 L -->|signed webhook| G
 UI <-->|WSS and WebRTC| L
 G -->|existing TLS RPCs only| M[Media and Location]
```

Group reserves one session, creates an opaque room, stores its SID and returns session details. Join grants signaling access with media disabled. After authorization, Group enables subscription and microphone for voice, adding camera for video. Data publication, screen sources, room administration and recording are excluded. Media retains storage ownership. There is no new application service, call-history API or call-specific gRPC server method.

## Settings

| Name | Default and meaning |
|---|---|
| LIVEKIT_ENABLED | false, exact true opts in |
| LIVEKIT_URL | unset, a shared WSS origin reachable by browser and Group. The server converts it to HTTPS for RoomService. No path, credentials, query or fragment. Development ws is limited to loopback |
| LIVEKIT_API_KEY | unset, server key identifier |
| LIVEKIT_API_SECRET | unset, whitespace-free server secret of at least 32 characters |
| LIVEKIT_TOKEN_TTL_SECONDS | 60, integer 1 through 300 |
| GROUP_TO_AUTH_GRPC_KEY | fresh distinct directional key for status lookup |
| AUTH_GRPC_HOST, AUTH_GRPC_PORT, AUTH_GRPC_CA_PATH | auth-user-service, 50051, /app/certs/circleup-ca.pem |

Use split DNS for a common reachable hostname. A container's localhost cannot reach the host browser's localhost. Never set browser environment values for signing keys. Keep secrets out of URLs, images and logs. Use the [LiveKit token guidance](https://docs.livekit.io/home/get-started/authentication/).

## State, failure and revocation

Migration [016](../services/group-service/migrations/016_group_calls.sql) is a proposal. A partial unique index serializes starts. Conditional state updates move creating to active to ending to ended, allowing failed creation to enter ending. A failed delete retains ending for retry. A group deletion nulls its reference so Group can still clean the room. Participant membership IDs survive removal to detect leave/rejoin. Only service_role has application table grants, with RLS and no client policies. No Auth foreign keys. Retain ended rows for reconciliation until a retention policy and safe purge window are approved.

Register POST /api/webhooks/livekit in LiveKit using the same signing key. Preserve body and Authorization through APISIX, with no bearer normalization or JSON transformation. [SDK webhook verification](https://docs.livekit.io/home/server/webhooks/) runs before JSON parsing. Limit payloads to 256 KiB. Signed room and participant notifications trigger a fresh RoomService snapshot. Old and duplicate events converge on current state without counting events or trusting reported identities. A missing active room or SID mismatch ends the session. Unrecognized rooms are ignored. LiveKit retries are finite. A non-overlapping Group sweep runs at startup and every 30 seconds, including orphaned rooms with known ended records. Creating rows get 60 seconds before recovery. Empty rooms request 120 seconds before first join and 30 seconds after last departure.

The sweep removes unauthorized or unverifiable participants, compares membership generations, and ends rooms on group deletion or feature loss. Leave revokes its admission before kicking. A failed operation may wait for the next sweep. Status outages can disconnect legitimate users. There is no Auth push event or hard revocation bound. Self-hosted token replay can allow brief re-entry or room recreation until expiration and reconciliation. A reissued grant uses the same user identity. Participant tracking reflects snapshots and may miss very short visits. Deploy a dedicated LiveKit project, validate server-side revocation and replay behavior, and agree on an Auth notification before claiming immediate removal. Reconciliation is sequential and per process. Benchmark large rooms, enforce gateway rate limits, and coordinate replicas before rollout.

## Local testing and transport

Run npm ci in services/group-service with Node 22.22+ recommended for the browser dependency tree. For a separate Docker lab use a fresh PowerShell session in that directory. These values are disposable and should never enter the common deployment.

```powershell
$env:LIVEKIT_API_KEY = [guid]::NewGuid().ToString()
$env:LIVEKIT_API_SECRET = [guid]::NewGuid().ToString('N') + [guid]::NewGuid().ToString('N')
$env:LIVEKIT_URL = 'ws://127.0.0.1:17880'
docker compose --env-file NUL -f demo/compose.yaml config --quiet
docker compose --env-file NUL -f demo/compose.yaml up -d
# Use only the isolated lab
docker compose --env-file NUL -f demo/compose.yaml down
```

The lab publishes only loopback signaling 17880 to 7880, ICE TCP 17881 and UDP mux 17882. Docker room management passed. Docker NAT candidate mapping is unverified. The native Windows test uses the same signaling and UDP ports and disables TCP, so run separately. Neither configuration provides cross-laptop media. Production requires trusted HTTPS and WSS, browser secure contexts, routable ICE candidates, verified NAT mapping, UDP or TCP fallback and possibly authenticated TURN/TLS for restrictive networks. Check [LiveKit port guidance](https://docs.livekit.io/home/self-hosting/ports-firewall/). Never proxy media through Group or gRPC.

## Review and release gates

1. Review 016 separately from unapplied 015. In a disposable database check role privileges, constraints, concurrent inserts, deletion with live rooms, and PostgREST schema visibility. No shared application until approved. For rollback disable calling, drain and reconcile rooms, preserve needed state, then with approval drop tables group_service.call_participants then group_service.call_sessions, followed by functions group_service.guard_call_admission(), group_service.guard_call_state() and group_service.call_allowed(uuid,uuid,text,uuid) in one transaction. Do not use CASCADE.
2. Confirm fresh credentials for all directions and Supabase, Auth allowlist and active/suspended/deleted semantics, verified DNS SANs, isolated feature provisioning and membership generation. The feature table has arbitrary uppercase keys. Missing flags deny. No rows were seeded.
3. Review Group-only compose.restricted.yaml with an approved GROUP_RELEASE_IMAGE digest, dedicated GROUP_DEPLOY_ENV_FILE, GROUP_CERT_DIR and approved TAILSCALE_IP. This separate template leaves calling disabled. The binding does not restrict the caller. Independently verify source ACLs and Docker forwarding, DNS, peer reachability and mounted read-only keys before approval. Never expose gRPC via Serve. Do not use the old override image for calling.
4. Verify APISIX forwarding without token logging, TLS, signed webhook delivery, real accounts on approved fixtures, physical devices, reconnection, revocation and cross-laptop media. Obtain approval before any shared change. The shared Compose, cleanup worker and other owners' services remain unchanged.

## Approved policy and concurrency

OWNER and MEMBER may start or join voice with VOICE_CALLS. Video requires VOICE_CALLS and VIDEO_CALLS. Missing flags deny. Only OWNER ends for everyone, including calls created by MEMBER. No administrator role. Group rechecks the account and membership generation after signing, before releasing the token. A database admission trigger takes a shared row lock against termination and validates membership and feature state. A final status read rejects an intervening end. Delivery, PostgreSQL commits, Auth and LiveKit are separate operations. An end can still occur after the final check and before the response reaches the browser.

Migration 016 can follow 014 without 015. It needs Group tables, access grants, current membership IDs, feature storage from 013 and the service_role RLS bypass used by the project. The original catalog inventory lacks explicit name collision checks for 016. The database owner can review [the read-only supplement](016_call_prerequisites.sql) before approving any hosted work. Verify PostgREST schema exposure and cache independently. No shared SQL was run.

Webhook and scheduled snapshots share a serial queue with up to 64 outstanding jobs per process. Overload returns 503 for retry. Auth lookup failures deny new grants with 503. A verified inactive/missing account produces 403. Both conditions can evict an existing participant. Missed callbacks wait for the next completed sweep, possibly longer than 30 seconds during backlog or dependency failures. Gateway controls should limit starts per group and joins per actor and IP, bound webhook delivery rates separately, and avoid logging Authorization, response bodies or query strings.

### Revocation limit

The configured TTL sets the original grant's nominal expiration. It does not bound acceptance or disconnect an established session. Local tests observed admission after nominal expiration and audio replay with refreshed credentials. See [Phase 3 evidence](LIVEKIT_TEST_REPORT.md#phase-3). Keep production disabled.

Auth has no verified push notification. Proposed Auth to Group event would carry event_id, user_id, status, version and occurred_at. Authenticate auth-user-service over verified TLS with its directional key and a separate explicit path allowlist. Persist an idempotent version check, confirm with CheckUserStatus, revoke outstanding admissions and remove live participants. Do not grant Auth generic room control. Coordinate delivery retries, acknowledgements and replay protections before adding a contract.

Participant checks continue after an individual removal or state write fails. The handler reports incomplete reconciliation with 503 after attempting the remaining participants. The next sweep retries against fresh state.

## Phase 3 admission and ingress

A Group-issued grant starts with publish, subscribe, data and participant metadata edits disabled. The metadata contains a per-call HMAC of the membership generation. It is visible to peers and conveys no authority on its own. The Group webhook handler or sweep compares the live metadata with the admission row and current membership. A stale generation cannot revoke a replacement row. Reconciliation rechecks account, room, flags, session and admission before granting source-restricted media via UpdateParticipant. A failed activation is retried. On removal failure, Group requests permission reduction and still reports failure for retry.

This check runs after signaling. Before removal an unauthorized client may observe room information or replace the authorized client with the same identity. UpdateParticipant addresses identity, so a session can change between check and update. Group checks the returned SID and metadata and removes a mismatched recipient. No distributed atomicity or hard deadline is implied. A fresh join in the same membership generation can also make an old grant match again. Existing clients must wait for permission before publishing.

The [LiveKit grant lifecycle](https://docs.livekit.io/frontends/reference/tokens-grants/) describes refresh and permission updates. Self-hosted removal and permission changes do not invalidate previous tokens. An SDK refresh can carry media authority independently of the short Group-issued token. The lab observed this with real audio. Do not deploy with a zero-reentry requirement. Consider an approved evaluation of LiveKit Cloud revocation, including its ten-minute revocation interval, time cutoffs, refreshed token coverage and operational costs. Verify every grant, including replacement grants, in acceptance tests. No managed service was provisioned. An alternative requires provider-enforced admission on every connection and resume, including fencing direct SFU access. A normal reverse proxy alone cannot guarantee this.

Require explicit room creation by the service. [Room configuration](https://docs.livekit.io/intro/basics/rooms-participants-tracks/rooms/) supports this on the tested server. Do not grant roomCreate to participants.

```yaml
room:
  auto_create: false
```

### Credential handling

Both parameter constructors in livekit-client 2.26.3 SignalClient.ts set access_token. See the [signaling protocol](https://docs.livekit.io/reference/internals/client-protocol/). No supported header-only browser connection was found. The SDK needs the signaling query. Group never adds credentials to page navigation or its REST paths. Keep application traffic on HTTPS and signaling on WSS with verified upstream TLS. A mandatory query-free signaling URL remains a blocker.

For a dedicated APISIX ingress, review the following example against the pinned gateway version. Keep the query for upstream signaling but never record it.

```yaml
nginx_config:
  http:
    access_log_format: '$request_method $status $request_time'
```

For a dedicated NGINX signaling location, disable access logs with `access_log off;` and retain the existing verified TLS and WebSocket forwarding settings. These are review fragments only. Do not log request lines, args, raw URLs, headers, bodies or Referer. Exclude signaling and token routes from APISIX logging plugins, tracing payloads, request mirrors, browser session capture and error collectors. Suppress/redact full URLs in ingress error logs and LiveKit diagnostics before persistence. Disable verbose SDK logging. Restrict log access and retention. Test a synthetic canary in successful, denied, malformed and reconnect requests and scan every sink for both raw and encoded forms. Fail release if any copy appears. Never submit a real JWT in a test report.

## Phase 4 token revocation findings (LiveKit v1.14.1)

Empirical testing on isolated `livekit/livekit-server:v1.14.1` with `livekit-server-sdk@2.21.0` (`services/group-service/src/calls/service.js` now passes `{ revokeTokenTs: BigInt(Math.floor(Date.now() / 1000)) }` in `evict()`, and `demo/livekit.yaml` enables `token_revocation`):

- **Self-hosted `v1.14.1` accepts `token_revocation` (`enabled: true`, `ttl: 11m10s`)** — verified against a live container (`bogus_unknown_key` fails YAML unmarshal). Passing `revokeTokenTs` is safely ignored when `token_revocation.enabled: false`.
- **Connected participants:** After `evict()` runs with `revokeTokenTs`, both the original token and a media-enabled refreshed-like token return `401 invalid token: revoked` on `/rtc/validate`.
- **Critical residual gaps (keep `LIVEKIT_ENABLED=false` in production):**
  1. **Pre-notification blind window:** Until Group learns of a suspension/deletion (no Auth push event yet; sweep runs every 30s) and calls `RemoveParticipant`, refreshed media-bearing tokens return `200` and can transmit audio (reproduced in Phase 3: 87,360 / 76,800 samples under 2.5s delayed webhook).
  2. **Absent-participant no-op:** In `v1.14.1`, `RemoveParticipant` on an already-disconnected participant silently returns `200` (~68 µs) without invoking `psrpc.Participant.RemoveParticipant` or recording revocation, leaving prior/refreshed tokens valid until expiry.
  3. **Same-second rejoin boundary:** `nbf === revokeTokenTs` was rejected (`401`); legitimate immediate rejoin requires ~1s backoff or client retry.
  4. **Restart / multi-node durability:** Single-node in-memory revocation clears on restart; multi-node requires Redis-backed verification (untested).
- **LiveKit server logging:** Run production LiveKit at `log_level: info` (never `debug`, which emitted `grantsJson` and `apiKey` in test logs). `services/group-service/src/middleware/requestId.js` was hardened to log `req.path` (query string stripped) and validate `x-request-id`.

### Revocation decision matrix

| Option | Closes post-kick replay (connected) | Closes pre-notification blind window | Handles absent participant / restart | Cost / complexity |
|---|---|---|---|---|
| **A. Self-hosted `v1.14.1` `token_revocation` + `revokeTokenTs` (implemented in Group)** | Yes (connected only) | No (needs Auth push) | No on absent; Redis needed for HA | $0 / low (already wired) |
| **B. Option A + Auth suspension/deletion push event + short TTL** | Yes | Minimizes window to push/network latency | Still bounded by `v1.14.1` absent-participant gap | $0 / medium (requires Auth contract) |
| **C. Managed LiveKit Cloud revocation evaluation** | Yes (Cloud-managed) | No (still needs Auth push before `RemoveParticipant`) | Cloud handles absent/distributed revocation (default 1m buffer unless explicit `revoke_token_ts`) | Paid usage / external vendor approval |
| **D. Custom admission-fenced signaling proxy / modified SFU** | Yes | Only with synchronous per-resume Auth check + direct-SFU fencing | Yes if stateful | High engineering & maintenance burden; needs explicit architecture approval |

**Recommendation:** Keep `LIVEKIT_ENABLED=false`. Prioritize Option B (durable Auth push notification + `token_revocation` + Redis verification if multi-node) for $0 self-hosted deployment, or formally approve a paid LiveKit Cloud evaluation (Option C) if absent-participant/distributed revocation guarantees are mandatory. Do not build Option D without separate architecture approval.

## Phase 5 Redis & multi-node revocation lab (2026-12-26)

Isolated testing with two `livekit/livekit-server:v1.14.1` nodes sharing `redis:7-alpine` (`--appendonly yes --appendfsync always`, `redis@sha256:7f7d30b7...`):

- **Multi-node & restart persistence (Trials 2–5):** Revoking a connected participant on Node A stored `token_revocation:room:<room>:participant:<user>` = `<revokeTokenTs+60>` (`TTL` ≈ 670 s) in Redis, returned **`401 invalid token: revoked`** on **both** Node A and Node B, persisted across **Node A restart** (room host cleared with `auto_create: false`; after recreating the room name, Node A & B still returned `401`), and persisted across **Redis AOF restart** (`revKeyAlive: true`, Node A & B still returned `401`).
- **CRITICAL anomaly reproduced repeatedly on `v1.14.1`:** The **first** revocation trial on a fresh node pair (`t1` in `task-1055`, `1061`, `1066`, `1076`, `1078`) returned **`200:success`** on both Node A and Node B **even after** the Redis key existed (`revVal = ts+60`), even for a token 120 s old, and even on a later re-check (`t1_later: 200/200`) and WebSocket reconnect (`OPEN_ACCEPTED`), while Trials 2–5 in the exact same cluster returned `401/401`. Treat `v1.14.1` self-hosted `token_revocation` as **unreliable as a sole revocation guarantee** until root-caused/retested on a newer LiveKit release or Cloud.
- **Absent-participant no-op persists with Redis:** Calling `RemoveParticipant` on an already-disconnected participant still silently returned `200:success` on both nodes without writing any Redis revocation key.
- **Auth notification draft:** See [docs/AUTH_LIFECYCLE_NOTIFICATIONS.md](AUTH_LIFECYCLE_NOTIFICATIONS.md) (proposal only — not in the 22-contract inventory).
- **Canary logging check:** At `log_level: info`, LiveKit emitted `0` raw/encoded JWT canary hits, `0` secret hits, and did not log `access_token=`; Group `requestId.js` emitted `0` canary hits (including raw CRLF header test). Note `info` logging alone does not guarantee zero leakage across error handlers, reverse proxies, or `debug` mode (which emits `grantsJson`).

## Phase 6 root-cause resolution (2026-12-26)

Source inspection of `livekit/livekit@v1.14.1` (`pkg/service/roomservice.go`, `pkg/service/auth.go`, `pkg/service/redisstore.go`) plus live isolated `v1.14.1` + `redis:7-alpine` tests resolved both prior anomalies (**no newer stable release exists after `v1.14.1`** as of `2026-12-26`; `v1.14.1` released `2026-12-16` is `latest`):

1. **Trial 1 `200/200` "anomaly" was an SDK test-harness artifact, NOT a server bug:** `livekit-server-sdk@2.21.0` `AccessToken` has no `notBefore` setter, so Phase 5's `t.notBefore = now - 10` was silently ignored and tokens were stamped with current `nbf`. When `RemoveParticipant` ran in the same Unix second as token mint (`nbf === revokeTokenTs`), `auth.go`'s strict `notBefore.Unix() > issuedAt.Add(60s).Unix()` (i.e. `revokeTokenTs > token.nbf`) allowed `200:success`. With real JWT `nbf = now - 10` and `now - 5`, **fresh cluster Trial 1 immediately returned `401:invalid token: revoked` on both Node A and Node B**.
2. **Absent-participant revocation DOES work on `v1.14.1`:** `roomservice.go` calls `RevokeToken` on both `err == nil` and `isParticipantNotFound(err)`. Live test with Group's 3-arg call `removeParticipant(room, identity, { revokeTokenTs: BigInt(ts) })` on an absent participant returned `err=null`, wrote the Redis key (`ts+60`), and rejected `nbf <= ts - 1` with `401:invalid token: revoked` on both nodes. Without `revokeTokenTs`, it returned `"participant does not exist"` and still stored `ts`.
3. **Actual remaining Group/LiveKit gaps (keep `LIVEKIT_ENABLED=false`):**
   - **Pre-notification blind window** (Auth push not implemented; Phase 3 measured `87,360 / 76,800` unauthorized audio samples during delayed webhook delivery).
   - **Same-second `revokeTokenTs === token.nbf` gap** (real `v1.14.1` strict `>` behavior): default SDK tokens minted in the same second as `evict()` return `200:success`. Recommended follow-up (not yet applied to keep `rc-phase4dev2` valid): pass `BigInt(Math.floor(Date.now() / 1000) + 1)` (allowed within server `±60s` bound) and update the stale comment in `src/calls/service.js:36-39`.
   - **Group `leave` skips `evict()` when absent** (`src/calls/service.js:91-92`), missing the chance to revoke unexpired/refreshed tokens for a participant who disconnected right before leaving.
   - **Signaling `?access_token=` query string** + unverified APISIX/NGINX/LiveKit error/proxy log redaction, plus Redis AOF durability required for HA restarts.

## Phase 7 Group-side revocation fixes (2026-12-26)

Applied in `services/group-service/src/calls/service.js` and verified in `tests/calls.test.mjs` + isolated LiveKit `v1.14.1` + `redis:7-alpine` AOF:

1. **Same-second revocation cutoff (`nowSec + 1`):** `evict()` passes `revokeTokenTs = BigInt(nowSec() + 1)` (strictly greater than same-second `token.nbf`, well within LiveKit's `±60s` window). Legitimate `join` right after revocation performs a **bounded wait** (`MAX_REJOIN_WAIT_MS = 2000`, `503` if skewed beyond 2s) until `nowSec() >= cutoff` and then **fully re-authorizes** (`CheckUserStatus`, membership, call active, room SID) before minting a fresh token — never bypassing revocation. Concurrent eviction during `join` checks `cutoffFor(callId, user) > mintSec` both before and after `store.admit()` (revoking and returning `409` on race).
2. **Absent-participant revocation & retry:** `request("leave")` now invokes `evict()` unconditionally (removing the `listParticipants` skip and stale comment). `sync()` checks disconnected unrevoked admissions (`!row.revoked && !isLive`) and calls `evict()` + guarded `store.revoke(..., row.authorized_at)` if unauthorized or unverifiable. Failed `evict()` calls are tracked in `pendingRevocations` (cleared on success, fresh `admit()`, or call end) so `sweep()` retries even for absent users without spamming completed leaves. Feature disablement, `end`, and group deletion continue to rely on `deleteRoom` + `room.auto_create: false`.
3. **Remaining timing & distributed assumptions:** In-memory `minValidNbf` and `pendingRevocations` coordinate within one Group process (cross-replica same-second `join` partially reads `entry.changed_at` when `revoked === true`; clients hitting immediate `401` on a legitimate rejoin should perform a short 1–2s backoff requesting a fresh token). Clock skew where LiveKit lags behind Group by `>1s` can still narrow the cutoff; keep NTP synchronized across Group and LiveKit. **Production `LIVEKIT_ENABLED` must stay `false`** until Auth push notifications close the pre-notification blind window and signaling query-string log redaction is verified.

## Phase 8 Compose deployment & ICE-TCP Docker Desktop note (2026-12-29)

- Added scoped [compose.livekit.yaml](../compose.livekit.yaml) and [livekit/livekit.yaml](../livekit/livekit.yaml) deploying `livekit/livekit-server:v1.14.1` + internal-only `redis:7-alpine` (`--appendonly yes --appendfsync always --save ""`, volume `circleup-livekit-redis-data`, resource limits, health checks, private gitignored `.env.livekit`).
- Switching `rtc` to **ICE-TCP-only** on loopback (`node_ip: 127.0.0.1`, `tcp_port: 17881`, `use_ice_lite: false`, `port_range_start/end: 0`, UDP `17882` removed) resolved the Windows Docker Desktop WSL2 UDP NAT failure with zero firewall rules or public ports, achieving bidirectional desktop Chrome audio and video RTP. Android 15 emulator Chrome Mobile `124.0.0` reached signaling over `adb reverse tcp:17880` but failed ICE media on loopback candidates; cross-device/emulator media requires routable LAN/TURN/TLS (`wss://` + TURN/TLS `443` or `3478`).
- Group migration `016_group_calls.sql` is applied on the shared DB (`LIVEKIT_ENABLED=false` retained). Member frontend now ships `LiveKitCallModal.jsx` + `callService.js` (`livekit-client@2.26.3`, memory-only tokens). Local-only `src/calls/lifecycle.js` and `017_proposed_account_lifecycle.sql` await owner approval before expanding `proto/group.proto` (22 → 23 contracts).

## Phase 7.1 authenticated WSS activation & lifecycle wiring (2026-12-29)

- Added `livekit/wss-proxy.mjs` (`livekit-wss` in `compose.livekit.yaml`, `127.0.0.1:17443` → `http://livekit:7880`, TLS 1.3, `SAN: DNS:localhost, IP Address:127.0.0.1`, query-string-free logs, CA private key stored outside the container mount dir). OS Root CA trust (`livekit-wss-ca.pem`) is a separate user-approved step.
- Group `calls/http.js` + `calls/service.js` now support `LIVEKIT_INTERNAL_URL` (internal `RoomServiceClient` URL) distinct from browser-facing `LIVEKIT_URL` (`wss://` enforced in `NODE_ENV=production`) and fail-closed `LIVEKIT_ALLOWED_GROUP_IDS` server-side allowlist (currently strictly `b2bca04b-142d-4e59-a807-1a51cd5ba88b`; unrelated groups denied `403`).
- Expanded canonical `proto/group.proto` (+ all 4 peer copies) with `NotifyAccountLifecycle` (`auth-user-service`-only allowlist in Group), fixed Auth `CheckUserStatus` to allow `group-service`, applied Group migration `017_proposed_account_lifecycle.sql` (atomic `record_account_lifecycle_event`, `RLS=t`, `service_role`-only), and wrote/PG18-rehearsed proposed Auth `003_proposed_account_lifecycle_outbox.sql` (**not applied to shared DB** — awaiting separate approval). Pre-notification blind window remains open until Auth `003` is applied and `AUTH_LIFECYCLE_OUTBOX_ENABLED=true`.
- End-to-end authenticated calling passed on SPKI-pinned desktop Chrome (voice & video RTP, signed webhooks `42` `204`/`0` `404`, `0` token leaks, `0` orphan DB rows). Android emulator ICE media remains blocked pending LAN/firewall/TURN approval.

## Phase 9.2.2 LiveKit Redis authentication hardening (2026-12-29)

- Hardened [compose.livekit.yaml](../compose.livekit.yaml) `livekit-redis` (`44cd5b06ce7b`, pinned `redis@sha256:7f7d30b7fdd09467bac58198a1f166dd69789d348d4fe859cccb20e0cf287fbe`) with `--requirepass`, `--protected-mode yes`, and authenticated healthcheck using CSPRNG `LIVEKIT_REDIS_PASSWORD` from gitignored `.env.livekit-redis` (distinct from Messaging Redis).
- Passed `LIVEKIT_REDIS_PASSWORD` directly to `livekit/livekit-server:v1.14.1` (`95528844e809`) via native `--redis.password` env binding verified from `/livekit-server help-verbose`, avoiding plaintext credentials in YAML.
- Preserved `circleup-livekit-redis-data` AOF (`831221 B`, `aof_last_write_status:ok`, `noeviction`, `DBSIZE=2` pre-test keys intact, backed up to scratch before cutover), `17880`/`17881/tcp`/`17882/udp`, and untouched `livekit-wss` (`f83a9681ec67`) & `messaging-redis` (`817669243f2e`).
- Verified unauthenticated `NOAUTH`, `WSS_VALIDATE=200:success`, revocation across Redis+LiveKit restart (`pre=200`, `postRevoked=401`, `postAbsent=401`, `afterRestartRevoked=401`, `afterRestartAbsent=401`, `afterRestartRejoin=200` after room recreate under `auto_create: false`, `endRooms=0`). Note: `circleup-livekit-livekit-1` still mounts `scratch/livekit-runtime.yaml` at `/etc/livekit.yaml:ro` (carries webhook key ID).
