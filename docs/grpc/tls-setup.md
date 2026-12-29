# TLS Certificate Setup & Management

All CircleUp gRPC servers present leaf certificates signed by the **CircleUp Development Root CA** (`CN=CircleUp Development Root CA`). Clients verify server certificates against `circleup-ca.pem` and enforce hostname matching against the certificate SAN (`DNS:<service-name>`).

---

## 1. Required Certificates & Provisioning Status

| Service | Server Cert File | Private Key File | Expected Container Path | Required SAN | Local Status |
|---|---|---|---|---|---|
| **Auth** | `auth.crt` | `auth-service.key` | `/app/certs/auth.crt`, `/app/certs/auth-service.key` | `DNS:auth-user-service` | **Present** (`services/auth-user-service/certs/`) — valid Dec 23 2026 – Mar 23 2027 |
| **Group** | `group.crt` | `group.key` | `/app/certs/group.crt`, `/app/certs/group.key` | `DNS:group-service` | **Missing locally** (supplied externally via `${CIRCLEUP_CERT_DIR}`) |
| **Location** | `location.crt` | `location.key` | `/app/certs/location.crt`, `/app/certs/location.key` | `DNS:location-service` | **Missing locally** (supplied externally via `${LOCATION_CERT_DIR}`) |
| **Media** | `media.crt` | `media.key` | `/app/certs/media.crt`, `/app/certs/media.key` | `DNS:media-service` | **Missing locally** (`services/media-service/certs/` has `circleup-ca.pem` only) |

All four containers also require `circleup-ca.pem` mounted read-only at `/app/certs/circleup-ca.pem` for outbound client verification.

---

## 2. Provisioning Missing Leaf Certificates (Signed by Existing CA)

Never regenerate or overwrite the shared Root CA without coordinating with every service owner. Use the existing Root CA key (`circleup-ca.key`, kept offline outside git) to issue missing leaf certs:

```bash
# Example for Media Service (repeat for group-service and location-service)
SERVICE_NAME=media-service
FILE_PREFIX=media
OUT_DIR=services/media-service/certs

openssl req -new -newkey rsa:2048 -nodes \
  -keyout "${OUT_DIR}/${FILE_PREFIX}.key" \
  -out "/tmp/${FILE_PREFIX}.csr" \
  -subj "/CN=${SERVICE_NAME}"

printf "subjectAltName=DNS:%s\n" "${SERVICE_NAME}" > "/tmp/${FILE_PREFIX}.ext"

openssl x509 -req \
  -in "/tmp/${FILE_PREFIX}.csr" \
  -CA /path/to/circleup-ca.pem \
  -CAkey /path/to/circleup-ca.key \
  -CAcreateserial \
  -out "${OUT_DIR}/${FILE_PREFIX}.crt" \
  -days 90 \
  -extfile "/tmp/${FILE_PREFIX}.ext"

chmod 644 "${OUT_DIR}/${FILE_PREFIX}.crt"
chmod 640 "${OUT_DIR}/${FILE_PREFIX}.key"
```

> **Permissions inside containers**: `group-service` and `location-service` run as `USER node` (UID `1000`). Ensure host-mounted private keys in `${CIRCLEUP_CERT_DIR}` and `${LOCATION_CERT_DIR}` are readable by UID `1000` inside the read-only bind mount.

---

## 3. Verification Commands

```bash
# Verify certificate SAN and issuer
openssl x509 -in services/auth-user-service/certs/auth.crt -noout -subject -issuer -ext subjectAltName -dates

# Verify certificate chains cleanly against CircleUp CA
openssl verify -CAfile services/auth-user-service/certs/circleup-ca.pem services/auth-user-service/certs/auth.crt
```

---

## 4. Rotation & Security Rules

1. Never commit `.key` or `.csr` files to git or copy `certs/` into Docker build contexts (excluded in root `.gitignore` and service `.dockerignore` files).
2. `*_TLS_SERVER_NAME` hostname override variables (e.g., `LOCATION_SERVICE_TLS_SERVER_NAME`, `GROUP_SERVICE_TLS_SERVER_NAME`) are rejected outside `NODE_ENV=development|test` (`500 *_CONFIG_ERROR`).
3. To rotate a leaf certificate, issue a new leaf cert under the active CA, update the mounted cert directory, and restart the container (`docker compose restart <service>`).
