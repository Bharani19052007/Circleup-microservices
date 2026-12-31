# Notification API v1

## Phase 13.2.1A contract verification

The canonical proto is restored from identical Notification and Auth client copies. The owner-only NotificationOwner.AuthorizeDelivery definition stays in src/proto/notification-owner.proto. Keep it behind NOTIFICATION_OFFLINE_ENABLED and the per-direction TLS service identity gate. It rejects bearer metadata. No user JWT is stored, synthesized or delegated. Online Group CheckMembership still requires the verified session and matching user.

The resolver binds one user, event ID, group, source, resource ID, type and purpose. Owner SQL checks the candidate and current resource relationship before returning a reference. Signed proofs live at most five seconds. Recheck membership, Auth active status and proof expiry on dispatch. Group invitations compare verified event-specific fingerprints via Auth and Group tags. Raw contact values stay out of the offline RPC. Auth projection approval is outstanding. Location remains session-only.

The ten decision tests and disposable TLS checks cover absent eligibility, wrong recipient, tampered or expired proofs, unrelated resources, membership removal and rejoin, disabled preferences, duplicate events and revocation before send. The lifecycle suite exercises suspension, restoration and terminal deletion. Group join time fences rejoined memberships in synthetic data. Validate production generation semantics separately. Auth CheckUserStatus is simulated in these offline fixtures. Only mock providers receive delivery attempts.

Earlier 13.2.1 statements about the missing root proto and mock-only authorization evidence are historical.

Local REST listens on 127.0.0.1 port 5008. GET /health returns process liveness only. All routes below require Authorization Bearer using the current Supabase session. Never put tokens in a URL. JSON limit is 16 KiB. Bad input returns 400, invalid identity 401, inactive local account 403, unavailable recipient resources 404 and conflicting subscriptions 409. Internal errors are sanitized.

| Method and path | Contract |
|---|---|
| GET /notifications | Optional category, limit 1–100 (default 25), cursor from previous next. Returns items, global unread and next. Sorted newest then descending UUID. A removed cursor requires a fresh first page. |
| GET /notifications/unread | Returns unread across all visible categories. |
| GET /notifications/stream | Authenticated fetch event stream. Each data frame carries revision and unread. Reconnect and refetch the list after interruption. |
| POST /notifications/:id/read | Mark one visible row read. Returns updated count. |
| POST /notifications/read-all | Mark all currently authorized rows read across filters. |
| POST /notifications/:id/archive | Dismiss a row and exclude it from unread. |
| GET /notifications/preferences | Current user's channel switches, category rules, muted groups and timezone. |
| PATCH /notifications/preferences | Supply only changed fields. category_prefs and muted_groups replace their entire maps. |
| POST /notifications/subscriptions | Browser PushSubscription JSON with HTTPS endpoint and keys.p256dh and keys.auth. Returns device id. |
| DELETE /notifications/subscriptions/:id | Revoke own active subscription and redact endpoint and keys. Returns 204. |

Preferences support in_app_enabled, push_enabled, email_enabled, quiet_hours_enabled, quiet_hours_start and quiet_hours_end (24-hour HH:mm), timezone (IANA), muted_groups (UUID to boolean), category_prefs (category to inApp, push and email booleans). Equal start/end disables the interval. Midnight wrap and daylight saving use local wall time. Security templates bypass quiet hours. Categories are auth_security, groups, messaging, calls, expenses, payments, location and events. Global opt-in and category opt-in are both required. A muted group suppresses new delivery.

## Private gRPC

Canonical proto/notification.proto uses circleup.notification.v1.NotificationService at notification-service port 50058. One-way verified TLS, exactly one x-service-name and x-service-key. Unknown identities, missing or duplicate metadata and malformed credentials are UNAUTHENTICATED. Wrong source or method is PERMISSION_DENIED. Invalid envelopes return INVALID_ARGUMENT.

SubmitEvent accepts only the authenticated service's namespace. Required fields are schema_version "1.0", event_id UUID, source_service, event_type, occurred_at UTC ISO timestamp ending Z, resource_type lowercase letters/underscores, resource_id UUID, and recipient_user_ids (1-200 candidate UUIDs, or empty for targeted invitations and Location only). Include group_id UUID except for Auth or direct Messaging. Optional actor_user_id UUID and scheduled_for UTC. Omit payload_json or send the empty object string. Do not include message text, location, amounts, account data or tokens. Returns accepted, duplicate, inbox_event_id and status. Receipt does not guarantee delivery.

| Caller | Allowed event types |
|---|---|
| auth-user-service | auth.security_alert, auth.password_changed, auth.new_signin |
| group-service | group.invitation_received, group.member_joined, group.member_removed, group.updated |
| messaging-service | messaging.new_message, messaging.mention, messaging.reply, messaging.missed_call |
| expense-service | expense.created, expense.updated, expense.settlement_requested, expense.settlement_confirmed |
| payment-service | payment.requested, payment.confirmed, payment.failed, payment.refunded |
| location-service | location.sharing_started, location.pin_created |
| event-planning-service | event.invitation_received, event.rsvp_changed, event.reminder |

Expense producer maps settlement.recorded and settlement.confirmed to the two settlement types. Payment maps payment.request_created to payment.requested. A caller's candidate list never grants access. See [recipient authority](NOTIFICATION_ARCHITECTURE.md).

NotifyAccountLifecycle permits only auth-user-service when explicitly enabled. Supply event_id and user_id UUIDs, ACTIVE, SUSPENDED or DELETED status, positive account_version and occurred_at UTC. Returns accepted, duplicate and stale. The scaffold's GetUserNotificationSummary is reserved and denied to every caller. No internal query is authorized.

## Phase 13.1.1 producer coverage

| Owner | New event types wired locally | Current authority |
|---|---|---|
| Auth | auth.new_signin, auth.password_changed, auth.security_alert | Changes to last sign-in time, password or restoration of an active profile. Only the active account itself. Password and contact values never enter the queue. |
| Group | group.invitation_received, group.member_joined, group.member_removed, group.updated | Pending unexpired email or phone invitation matching a verified contact. No generic link broadcast. Current members for membership and name, description or owner changes. Exclude joining or removed user from their membership event. |
| Messaging | messaging.new_message | New non-system message, active unmuted conversation participant at send and read time, sender excluded. Exclude deleted messages. |
| Location | location.sharing_started, location.pin_created | Active unexpired sharing start or new pin, valid sharer membership generation, current group member other than sharer. No position updates, coordinates or labels. |
| Expense | expense.created, expense.updated, expense.settlement_requested, expense.settlement_confirmed | Active included participants or current parties to a non-cancelled settlement. |
| Payment | payment.requested, payment.confirmed, payment.failed, payment.refunded | Current payer or recipient on the referenced non-expired, non-cancelled request. Refund transaction resolves to its request. No amounts or provider fields. |

The other template types remain reserved. No independent mention, reply, missed-call or Event Planning capture is enabled. Group-scoped deliveries require an authenticated feed request. The generic payload is always used for external previews.

## Directional TLS configuration

Each row requires two independent 64-hex values. Use different keys across all rows and directions. Every call sends exactly one x-service-name and x-service-key. Auth lifecycle shares the Auth-to-Notification direction. Only Group checks receive the user bearer.

| Owner DNS SAN | SubmitEvent to Notification | Notification to owner |
|---|---|---|
| auth-user-service | AUTH_TO_NOTIFICATION_GRPC_KEY | NOTIFICATION_TO_AUTH_GRPC_KEY |
| group-service | GROUP_TO_NOTIFICATION_GRPC_KEY | NOTIFICATION_TO_GROUP_GRPC_KEY |
| messaging-service | MESSAGING_TO_NOTIFICATION_GRPC_KEY | NOTIFICATION_TO_MESSAGING_GRPC_KEY |
| location-service | LOCATION_TO_NOTIFICATION_GRPC_KEY | NOTIFICATION_TO_LOCATION_GRPC_KEY |
| expense-service | EXPENSE_TO_NOTIFICATION_GRPC_KEY | NOTIFICATION_TO_EXPENSE_GRPC_KEY |
| payment-service | PAYMENT_TO_NOTIFICATION_GRPC_KEY | NOTIFICATION_TO_PAYMENT_GRPC_KEY |

- NotificationService.SubmitEvent and Auth-only NotifyAccountLifecycle use notification-service:50058. GetUserNotificationSummary is denied.
- AuthService.CheckUserStatus uses auth-user-service:50051. GroupService.CheckMembership uses group-service:50052 and the verified recipient bearer. No other existing Auth or Group methods were granted.
- Each isolated owner listener uses private TCP 50158 and the contract in services/notification-service/src/proto/notification-owner.proto. Only notification-service can invoke circleup.notification.owner.v1.NotificationOwner.Resolve with user_id and 1-200 event_ids. The response contains only matching opaque references. CheckContext is Group-only and checks 1-200 event, group, timestamp and optional sharer membership references. Group verifies the bearer matches user_id. No JWT is persisted.
- Each server certificate must chain to the approved shared Root CA, mounted read-only at /app/certs/circleup-ca.pem. The certificate SAN must match the exact DNS host dialed. With separate owner DNS, set the corresponding AUTH_OWNER_HOST, GROUP_OWNER_HOST, MESSAGING_OWNER_HOST, LOCATION_OWNER_HOST, EXPENSE_OWNER_HOST or PAYMENT_OWNER_HOST and issue the matching SAN. Use dedicated read-only server key mounts. No hostname overrides, public listeners, Tailscale Serve or test certificates. Configure GRPC_TLS_CERT_PATH, GRPC_TLS_KEY_PATH and NOTIFICATION_GRPC_CA_PATH. Notification also uses AUTH_GRPC_CA_PATH and GROUP_GRPC_CA_PATH.

## Phase 13.2.1 offline contract (local only)

The canonical root proto is empty in this checkout. Reconcile it against both service copies before contract release. The six rows above define 12 independent 64-hex directional credentials. Provision each value only to its authenticated sender and intended receiver. The Auth and Group directions also serve existing peer checks. Review the shared service identities across processes before provisioning. Never substitute another service's key.

NotificationOwner.AuthorizeDelivery on internal TLS port 50158 accepts only notification-service with the matching reverse key, no authorization header and NOTIFICATION_OFFLINE_ENABLED explicitly enabled. Group CheckMembership, Resolve and CheckContext retain their existing session rules. No recipient token is persisted, issued or forwarded by the offline path.

1. Require active Auth status and local lifecycle eligibility. Bind a single user, event, source, group, resource, resource type and event type. Both sides allow only the reviewed pairs in src/offlineDecision.mjs. No list RPC.
2. Messaging checks current conversation participation, mute, join time and undeleted message. Expense checks included participation or settlement parties. Payment checks current request parties and state. The source signs the tuple, occurrence time, membership reference where available and five-second expiry. Group compares the proof with its own key and checks current membership joined by event time. Group-native events use Group's own destination and current membership. Join time is a generation proxy. Require explicit generation binding or prove immutable monotonic rejoin semantics before live use.
3. Invitations use an Auth confirmation tag and a pending, unexpired, matching Group invitation with a different inviter. No plaintext contact in the proof. The proposed projection is unapproved. Wildcard Location remains session-only pending consent and generation evidence.
4. Recheck Auth and expiry after Group responds. At dispatch lock local account, preferences and applicable active subscription, check category, mute and quiet hours, and repeat scoped authorization before mock delivery. Denials suppress, failures retry through bounded leases. The remaining cross-service interval before provider acceptance is not atomic. Require an idempotent provider and race tests before real sends.

The draft expects distinct 32-byte proof files per issuer shared only with Group, separate from gRPC keys. Only Auth, Expense, Payment and Messaging issue proofs. Location loads no proof keys. Notification must never receive signing files. Keep the feature disabled. Ten synthetic decision tests cover call routing, denial, changing status, stale proof, repeated attempts, unsupported purposes, Location exclusion and invitations. Mocked owner decisions do not prove SQL, proof transport, queue deduplication or real delivery.

## Phase 13.2.1B - API evidence

Checkpoint 925624c retains the six inbound and six outbound credentials in the direction matrix above. Require verified server DNS and CA, one service identity and one distinct 64-hex service key per direction. The Notification identity may use the owner's purpose-bound AuthorizeDelivery only where enabled. Group CheckMembership still requires a verified matching session. Location stays session-only. No tokens are synthesized for offline recipients.

The fixture enumerated 17 distinct initial captures and separately checked group.member_removed after revocation. This covers the 18 requested capture types at the synthetic trigger level. Two Auth security events depend on a synthetic auth.users trigger confined to the fixture. Never install it on managed GoTrue. Supported sign-in and password-change signals, per-type acknowledgements through restored producers, production join-generation behavior and Auth contact projection acceptance remain open. The additional seeded template names are not proof of producer support.
