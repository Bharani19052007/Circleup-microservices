# gRPC Testing & Troubleshooting Guide

Each microservice contains automated tests built with Node's native test runner (`node --test`), ephemeral OpenSSL CA/leaf certificates generated in `os.tmpdir()`, and dependency-injected mock Supabase DB/Auth clients where live database credentials are absent.

> **Important**: Automated mock/ephemeral-TLS tests verify TLS verification, SAN checks, directional authentication, allowlists, UUID validation, error sanitization, retry bounds, deadlines, and shutdown. They do **not** replace isolated live integration testing against real Supabase databases and Docker containers.

---

## 1. Per-Service Test Execution

Run from the repository root (`circleup-microservices/`):

```bash
cd services/auth-user-service && npm test
cd ../../services/group-service && npm test
cd ../../services/media-service && npm test
cd ../../services/location-service && npm test
```

### What Each Suite Verifies

1. **`services/auth-user-service`** (31 tests across 5 files):
   - [`fault-injection.test.mjs`](../../services/auth-user-service/tests/fault-injection.test.mjs): Account deletion/suspension/reactivation fault injection, concurrent last-admin protection.
   - [`grpc-hardening.test.mjs`](../../services/auth-user-service/tests/grpc-hardening.test.mjs): Fail-closed config, UUID & `MAX_BATCH_SIZE = 100` pre-dedup checks, sanitized gRPC errors, bidirectional Group/Media RPC isolation over TLS.
   - [`group-client.test.mjs`](../../services/auth-user-service/tests/group-client.test.mjs): Auth→Group client TLS CA, SAN enforcement, JWT forwarding, all 6 Group RPCs, bounded retries (`<= 3`).
   - [`location-client.test.mjs`](../../services/auth-user-service/tests/location-client.test.mjs): Auth→Location retry clamping, permanent error pass-through, corrupted CA PEM recovery, cache reset on config changes.
   - [`cross-service-mesh.test.mjs`](../../services/auth-user-service/tests/cross-service-mesh.test.mjs): All 4 real gRPC servers running simultaneously over TLS exercising Auth↔Location, Auth↔Group, Group↔Auth, Group↔Media, Group↔Location, Media↔Auth, and Media↔Group RPCs with `x-request-id` correlation.
2. **`services/group-service`** (3 tests in [`grpc-integration.test.mjs`](../../services/group-service/tests/grpc-integration.test.mjs)):
   - Fail-closed startup (missing certs, invalid/duplicate keys), real TLS Group server allowlists (`auth-user-service`, `media-service`, `location-service` restricted to `CheckMembership`), user JWT impersonation rejection, outgoing Auth/Media/Location TLS clients, batch limits, wrong CA rejection, and graceful shutdown.
3. **`services/media-service`** (3 tests in [`grpc-integration.test.mjs`](../../services/media-service/tests/grpc-integration.test.mjs)):
   - Mandatory TLS enforcement (`GRPC_TLS_ENABLED=false` rejected), key distinctness, `group-service` vs read-only `api-gateway` allowlists, UUID validation, error sanitization, `NOT_FOUND` mapping, fixed `groupClient.js` (`GetStorageLimit` + JWT), `authClient.js`, and shutdown.
4. **`services/location-service`** (3 tests in [`grpc-integration.test.mjs`](../../services/location-service/tests/grpc-integration.test.mjs)):
   - Mandatory `AUTH_SERVICE_SECRET` + `GROUP_TO_LOCATION_GRPC_KEY` distinctness, caller isolation (`StopUserLocationSharing` vs Group RPCs), JWT identity check, outgoing `group.client.js` TLS/CA/retries, and graceful shutdown.

---

## 2. Docker & Lint Checks

```bash
# Validate Compose YAML resolution (supply real cert dirs when available)
CIRCLEUP_CERT_DIR=/tmp LOCATION_CERT_DIR=/tmp docker compose config -q

# Check whitespace/merge markers across repo
git diff --check
```

---

## 3. Common Error Codes & Troubleshooting

| gRPC / AppError Code | Meaning | Typical Cause |
|---|---|---|
| `UNAUTHENTICATED` (`16`) | Invalid service or user credentials | Missing/mismatched `x-service-name`, wrong 64-hex `x-service-key`, or expired/missing user Bearer JWT |
| `PERMISSION_DENIED` (`7`) | Valid caller blocked from RPC or user mismatch | Caller invoking non-allowlisted RPC (e.g., `location-service` calling `CheckGroupExists`), or `request.user_id !== jwt.sub` |
| `INVALID_ARGUMENT` (`3`) | Malformed input rejected | Non-UUID identifier, empty batch, batch size `> 100`, or invalid `StopScope`/`StopReason` |
| `UNAVAILABLE` (`14`) | Connection / TLS handshake failure (retried up to 3x) | Target service down, wrong CA (`wrong-ca.pem`), expired cert, or SAN hostname mismatch |
| `DEADLINE_EXCEEDED` (`4`) | Call exceeded per-attempt deadline (retried up to 3x) | Downstream hang or unreachable host (`5000ms` / `10000ms` / `3000ms` default timeouts) |
| `*_CONFIG_ERROR` (`500`) | Startup/client configuration validation error | Duplicate directional keys, non-64-hex secret, missing CA file, or `*_TLS_SERVER_NAME` set in `production` |
