# Provider setup and local safety

## Phase 13.2.1A owner configuration

Each owner needs its own read-only OWNER_DECISION_KEY_FILE containing 32 random bytes. The database owner separately registers only the SHA-256 digest in that schema's notification_decision_verifier. The installer creates an empty verifier. Readiness fails if the mount or corresponding digest is missing or incorrect. Supply the value only as a bound parameter over verified database TLS. Disable bind-value logging and tracing. Never reuse it as a login password, device key, gRPC key or proof key. During rotation pause that owner, replace the digest and mount together, verify restricted readiness and decision denials, then resume. Only disposable fixture secrets were created.

Keep all 12 directional service credentials distinct. Group needs separate proof keys shared individually with Auth, Messaging, Expense and Payment. Scope OFFLINE_PROOF_DIR to the relevant issuer files. Location gets no offline proof keys. Keep NOTIFICATION_DEVICE_KEY_FILE exclusive to Notification. All provider and offline flags remain off pending approval. The browser harness used denied synthetic permission, mock delivery and isolated desktop/mobile views. Real push, email, key rotation and shared-device revocation need separate acceptance.

Local delivery uses deterministic in-memory mock providers keyed by job ID. Never treat a mock sent state as external receipt. The runtime does not select live transports from environment variables. The adapters in src/providers.js accept injected webPush.sendNotification and email.sendMail transports and a trusted resolveAddress callback. Tests inject capture functions only. No live provider, VAPID generation, OS permission changes or external delivery were used.

## Web Push

- Use an HTTPS origin, an active service worker and an explicit user gesture. Use userVisibleOnly true and a VAPID application server public key. Keep the private part server-side. See [MDN PushManager.subscribe](https://developer.mozilla.org/en-US/docs/Web/API/PushManager/subscribe).
- On iOS and iPadOS use a supported Home Screen web app and request permission through user interaction. See [WebKit Web Push guidance](https://webkit.org/blog/13878/web-push-for-web-apps-on-ios-and-ipados/).
- Configure VITE_NOTIFICATION_URL with the trusted Notification origin without a trailing slash. The UI stays hidden when absent. Set VITE_NOTIFICATION_VAPID_PUBLIC_KEY only after approval for browser registration. Never expose private configuration via Vite. Registration is user-initiated. The worker displays generic copy and opens /app.
- The subscription API accepts fcm.googleapis.com, updates.push.services.mozilla.com and web.push.apple.com only. Check supported browser endpoint formats before rollout. Validate actual curve keys, enforce egress restrictions and block redirects in the approved transport. Rehearse key rotation and sign-out, and revoke invalid devices. A provider 404 or 410 redacts the subscription and terminates the job.
- External delivery must use bounded deadlines, avoid content previews and tolerate repeats. A device may receive an already accepted push after revocation. Keep all payloads generic.

## Email

Use an approved TLS mail transport, verified sender identity, restricted credentials, bounce handling and a verified recipient resolved at send time. Never accept a destination address from an event. For example [Amazon SES identity requirements](https://docs.aws.amazon.com/ses/latest/dg/verify-addresses-and-domains.html) require sender verification and restrict sandbox recipients. No provider has been selected or provisioned. Classify permanent failures in the transport and redact vendor responses. Suppress inactive accounts, respect preference changes, and test with capture-only mailboxes before considering external delivery.

## Acceptance still required

Review account switching and multi-browser subscription recovery, responsive rendering, offline reconnect, permission denial, sender identity, accessibility, timezone transitions and mobile support. Rehearse crash recovery and deduplication with the selected transport. Confirm owner approvals and [deployment gates](NOTIFICATION_ARCHITECTURE.md) before enabling any provider.

## Device storage hardening

Apply Notification 003_protect_devices after 002. Supply NOTIFICATION_DEVICE_KEY_FILE as a read-only secret mount containing exactly 32 random binary bytes from a managed secret store. Use the same key across replicas for this environment only. Never reuse a directional key, VAPID key or database credential. Missing key disables registration with HTTP 503. Invalid length stops startup. No permanent key was generated locally.

The vault derives separate encryption and lookup keys with HKDF-SHA256. Each registration uses AES-256-GCM, a fresh 12-byte IV and a 16-byte authentication tag. The recipient and keyed endpoint index are bound as additional authenticated data. The legacy endpoint and p256dh_key columns hold keyed fingerprints, auth_key is redacted and sealed_device contains the encrypted record. Revocation clears the ciphertext and replaces lookup fields. A different key or recipient fails authentication. Never log request bodies, addresses, endpoint URLs, headers, key material, provider responses or ciphertext. Failed delivery enters bounded retry or terminal handling with generic diagnostics.

This version uses one active master key. Rotation requires a coordinated offline re-encryption procedure or revocation and re-enrollment. Do not replace a live mount in isolation. Browser logout clears the UI session and cached notifications. Device removal is separately available. Automatic device unbinding at logout, provider bounce processing, key rotation rehearsal and real platform consent remain deployment gates. Local tests used an ephemeral in-memory device key and denied browser permission through a synthetic browser stub.

## Phase 13.2.1 deployment hold

Keep all real provider credentials absent. The current server selects mock providers. Mount the separately escrowed 32-byte NOTIFICATION_DEVICE_KEY_FILE read-only only in Notification. Inventory its version outside Git. Pause registration and delivery for rotation, snapshot and test decryption privately, then re-seal under the new key with new lookup indexes and verify every active binding before switching replicas together. Retain the paired old ciphertext snapshot and old key for rollback. No rotation utility has been validated. Alternatively obtain explicit approval for revocation and re-enrollment.

Settings logout now attempts the user's authenticated DELETE and browser unsubscribe in parallel before losing the token. The helper limits the server request to 2.5 seconds, accepts 404 and clears the stored device ID after server success. Offline failure can leave a server binding. Verify retry on reconnect, shared-browser account switching, alternate logout paths and lifecycle invalidation before push approval. A local logout alone cannot prove server revocation. Provider 404/410 must revoke and redact the device. Never retain a JWT for cleanup.

## Phase 13.2.1B - provisioning hold

No live transports or permanent credentials were provisioned. Mock sends and public grpc-node loopback fixtures establish local behavior only. Require separate owner approvals for the 12 directional secrets, seven distinct server identities, six SQL decision capabilities, restricted logins, four issuer proof keys and the Notification-only 32-byte NOTIFICATION_DEVICE_KEY_FILE. Use the exact DNS and network plan in the architecture document. Mount keys read-only outside image layers and exclude secrets from backups of source code. Before external activation verify production trust, device re-encryption or re-enrollment, logout and subscription revocation, supported Auth signals, provider idempotency and delivery consent.
