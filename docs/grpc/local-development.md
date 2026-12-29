# Local Development Guide

This guide describes how to run the four CircleUp Node.js microservices locally on Linux/macOS/Windows outside Docker.

---

## 1. Prerequisites

- **Node.js 24+** (`v22+` supported by `group-service`)
- Installed dependencies in each service directory:
  ```bash
  for svc in auth-user-service group-service media-service location-service; do
    (cd "services/${svc}" && npm ci)
  done
  ```
- Each service's `.env` copied from its `.env.example` and configured with valid Supabase credentials and coordinated directional 64-hex gRPC keys.
- Valid server certificates/keys if enabling local gRPC servers (`AUTH_GRPC_ENABLED=true`, `LOCATION_GRPC_ENABLED=true`, `MEDIA_GRPC_ENABLED=true`).

---

## 2. Host Override Settings for Cross-Service Local Runs

Because default `.env.example` files target Docker DNS hostnames (`auth-user-service`, `group-service`, `location-service`, `media-service`), running multiple services directly on `127.0.0.1` requires overriding:

1. Server TLS paths to local file paths (`./certs/...`), and `GRPC_HOST=127.0.0.1` (or `0.0.0.0`).
2. Client target hosts to `127.0.0.1` and local CA path (`./certs/circleup-ca.pem`).
3. Development-only TLS server name overrides (only permitted when `NODE_ENV=development` or `NODE_ENV=test`):
   - In Auth `.env`: `LOCATION_SERVICE_TLS_SERVER_NAME=location-service`, `GROUP_SERVICE_TLS_SERVER_NAME=group-service`
   - In Group `.env`: `AUTH_GRPC_TLS_SERVER_NAME=auth-user-service`, `LOCATION_GRPC_TLS_SERVER_NAME=location-service`, `MEDIA_GRPC_TLS_SERVER_NAME=media-service`
   - In Media `.env`: `GROUP_GRPC_TLS_SERVER_NAME=group-service`, `AUTH_GRPC_TLS_SERVER_NAME=auth-user-service`
   - In Location `.env`: `GROUP_GRPC_TLS_SERVER_NAME=group-service`

---

## 3. Startup Commands

Run each service from its own directory so `.env` resolution works cleanly:

```bash
# Terminal 1 - Auth & User Service (REST 5001, gRPC 50051)
cd services/auth-user-service && npm run dev

# Terminal 2 - Group Service (REST 3002, gRPC 50052)
cd services/group-service && npm run dev

# Terminal 3 - Location Service (REST 5000, gRPC 50053)
cd services/location-service && npm run dev

# Terminal 4 - Media Service (REST 5004, gRPC 50054)
cd services/media-service && npm run dev
```

*(Optional background worker for Group cleanup outbox)*:
```bash
cd services/group-service && node src/workers/locationCleanup.js
```

> **REST-only fallback on host**: Auth can run with `AUTH_GRPC_ENABLED=false` and Media with `MEDIA_GRPC_ENABLED=false` during host REST debugging if leaf certs are unavailable. Never disable `GRPC_TLS_ENABLED` (`true` is enforced whenever Media gRPC starts).
