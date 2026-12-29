# Docker Compose Deployment Guide

The root [`docker-compose.yml`](../../docker-compose.yml) runs all four microservices on the shared `circleup-network` bridge network with internal TLS gRPC communication.

---

## 1. Container Security & Networking Architecture

- **Published REST ports**:
  - `auth-user-service`: `5001:5001`
  - `group-service`: `3002:3002`
  - `location-service`: `5000:5000`
  - `media-service`: `5004:5004`
- **Private gRPC ports**: `50051`, `50052`, `50053`, `50054` are open only on `circleup-network` (not bound on host interfaces).
- **Hardening applied across all four services**:
  - `read_only: true` root filesystem (`media-service` mounts `/tmp` as `tmpfs` for image/sharp compatibility)
  - `cap_drop: [ALL]` and `security_opt: [no-new-privileges:true]`
  - `init: true` and `stop_grace_period: 25s`
  - Container `HEALTHCHECK` probes on REST health endpoints (`/api/auth/test`, `/health`)
  - Read-only certificate bind mounts (`read_only: true`, `create_host_path: false`)
  - `.dockerignore` blocks `.env*`, `*.key`, `*.pem`, `*.crt`, `*.csr`, and `certs/` from entering images.

---

## 2. Pre-Flight Requirements Before `docker compose up`

1. **All 4 `.env` files configured**:
   - Ensure `services/location-service/.env` defines `AUTH_SERVICE_SECRET` matching `services/auth-user-service/.env`.
   - Ensure every service `.env` has distinct 64-hex keys matching the communication matrix.
2. **All 4 certificate sets provisioned**:
   - `services/auth-user-service/certs/` (`auth.crt`, `auth-service.key`, `circleup-ca.pem`)
   - `${CIRCLEUP_CERT_DIR}` (`group.crt`, `group.key`, `circleup-ca.pem`, readable by UID `1000`)
   - `${LOCATION_CERT_DIR}` (`location.crt`, `location.key`, `circleup-ca.pem`, readable by UID `1000`)
   - `services/media-service/certs/` (`media.crt`, `media.key`, `circleup-ca.pem`)

---

## 3. Windows PowerShell Deployment Commands

Run from the repository root (`circleup-microservices\`):

```powershell
# 1. Set external certificate directories required by docker-compose.yml
$env:CIRCLEUP_CERT_DIR = "C:\path\to\group-certs"
$env:LOCATION_CERT_DIR = "C:\path\to\location-certs"

# 2. Validate Compose configuration
docker compose config -q

# 3. Build all four microservice images
docker compose build

# 4. Start the full stack in detached mode
docker compose up -d

# 5. (Optional) Also start the Group location cleanup worker using the cleanup overlay
docker compose -f docker-compose.yml -f compose.cleanup.yaml up -d

# 6. Check container health and startup logs
docker compose ps
docker compose logs --tail 50 auth-user-service group-service location-service media-service
```

To gracefully stop all services:

```powershell
docker compose down
```

---

## 4. Troubleshooting Container Startup

| Symptom | Likely Cause | Fix |
|---|---|---|
| `Set CIRCLEUP_CERT_DIR` / `Set LOCATION_CERT_DIR` error | Host env vars unset | Export both directory variables before invoking `docker compose` |
| `EACCES: permission denied` reading `/app/certs/*.key` | Host file permissions too strict for container `USER node` (`1000`) | Make mounted keys readable (`chmod 640` / matching group or UID `1000`) |
| `AUTH_SERVICE_SECRET is missing or must be a valid 64-character hex key` | Location `.env` missing `AUTH_SERVICE_SECRET` | Add the shared 64-hex key matching Auth's `.env` |
| `TLS hostname override is not permitted outside development or test environments` | `*_TLS_SERVER_NAME` left set in `.env` while Compose sets `NODE_ENV=production` | Remove `*_TLS_SERVER_NAME` from production `.env` and ensure SAN matches DNS |
