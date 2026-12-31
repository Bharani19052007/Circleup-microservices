# Phase 13.1.1 notification architecture

## Phase 13.2.1A - recovered local candidate (2026-12-31)

This section supersedes earlier missing-file, broad relay grant and replay findings. All live gates remain closed. Earlier raw SQL checksums describe the pre-recovery tree only. Use the private post-recovery source manifest for current bytes.

### Recovery evidence

The owner-only pre-edit snapshot 20261231T032340Z-before preserved 78 paths including the zero-length files. The branch was feature/notification-service at d17a3c8 with no committed Notification service tree. Reachable history, unreachable Git trees, local backup searches and VS Code history yielded no complete original. No connected OneDrive version-history access was available. Empty service files shared a 2026-12-31 08:34:16 local modification time. The cause is unverified.

| Evidence | Files and treatment |
|---|---|
| Two byte-identical surviving service/client copies | Restored proto/notification.proto. Notification and Auth service copies remain unchanged. |
| December 30 local agent command output | Recovered package.json, 001_create_notification_tables.up.sql, 007_proposed_notification_lifecycle_destination.sql, src/config/db.js, src/utils/grpcUtils.js, Dockerfile and .dockerignore. Normalized damaged comment encoding. Added Auth locking, verified DB transport requirements, owner code packaging and context exclusions. |
| Partial outputs plus executable contracts | Reassembled src/config/migrate.js and rewrote transaction handling. Reconstructed 002_notification_rls_and_role.up.sql from actual helper, RLS, retention and grant fragments. Restored used exports of src/utils/errors.js. Rebuilt guarded 001 down cleanup, .gitignore and blank .env.example. No byte-for-byte claim for session text. |
| New work | migrationGuard.js, producer/migrate.js, six producer/decisions SQL files, restricted login tests, TLS owner test process and hardening in existing files. No unused Redis implementation was introduced. |

### Database boundaries

Only use runMigrations for Notification and migrateProducer(client, source) for producers. Raw SQL fragments alone are not installation entry points. Notification 001-004 run together. Each producer runs under its own transaction, advisory lock and schema with a retained 000_notification_queue entry, 001_notification_capture_<owner> and optional Auth-only 002_notification_contacts. The history digest is SHA-256 of the ordered JSON array of LF-normalized SQL strings. An identical replay skips installed parts and changed content fails. Existing Notification schemas without verified history require manual reconciliation. Do not silently adopt or upgrade old broad-grant installs. Auth 007 remains a single Auth-owned transaction using a shared public-schema lock, constraint replacement, function replacement and conflict-safe disabled destination insertion. It preserves an existing destination's enablement. It has no separate checksum ledger. Verify its release hash before use.

| Login membership | Source boundary | Allowed decision |
|---|---|---|
| notification_app | notification_service | Forced RLS, service-only inbox/jobs/audit/lifecycle/matches and recipient-scoped feed, preferences and subscriptions. Read-only templates. |
| notification_relay_public | public | Active account for a captured Auth event. Optional verified contact fingerprints require separate approval. |
| notification_relay_group_service | group_service | Targeted group events, current membership at event time and pending invitation checks. |
| notification_relay_messaging_service | messaging_service | Undeleted message with current unmuted participation and join-time check. |
| notification_relay_location_service | location_service | Session-only live sharing or pin reference with actor generation. No offline authorization. |
| notification_relay_expense_service | expense_service | Included active expense participant or eligible settlement party. |
| notification_relay_payment_service | payment_service | Payer or recipient of an eligible request. |

Relay roles are NOLOGIN. Each restricted login inherits one role. It has schema USAGE, SELECT on its own queue under source and destination RLS, UPDATE only on status, attempts, lease_token, lease_expires_at and next_attempt_at, and EXECUTE on its decision functions. No source table grants or policies are added. Functions use SECURITY DEFINER with fixed search paths and no general caller EXECUTE. The owner must control schema CREATE rights, function ownership and default grants. Verify effective permissions again on a full restored schema.

A user setting is caller-controlled. Functions additionally require an independent 32-byte owner capability checked against an owner-only digest. Neither a login nor a user setting alone is sufficient. The service remains trusted to authenticate the request and bind the subject. Protect SQL bind parameters from logging. Decision functions return event references, eligibility or event-specific fingerprints. They do not return member directories or financial records.

### Disposable verification and rollback

PostgreSQL 17.12 ran on loopback with temporary storage. Tests ran against synthetic GoTrue, profiles and Location fixtures plus selected owner migrations. Tests cover concurrent installs, induced transaction failure, checksum rejection, disabled triggers, empty initial queues, retained history, unchanged existing table ACLs and policies, repeated rollback and reinstall. Capture rollback retains queues and verifier data, drops new triggers, decision functions and relay queue policy, and revokes queue privileges. Revoke owner access separately before retiring an installation. Notification down cleanup is destructive and restricted by the runner to named loopback test databases. Never use it for shared rollback.

Five separate TLS owner fixture processes exercised Auth, Group, Messaging, Expense and Payment handlers. All six sources used real restricted logins. Local PostgreSQL connections used disposable fixture authentication. Public grpc-node test certificates were limited to loopback. This does not establish managed Supabase compatibility, production DNS/certificate readiness, atomic cross-service authorization or provider delivery.

## Earlier design and checkpoint history

Local work based on d17a3c8. CU-81 through CU-85 remain pending live acceptance. No shared migration, producer registration, external provider or deployment is enabled.

## Ownership and flow

1. Six independent source databases or schemas capture local changes using disabled AFTER triggers. Each transaction writes a new envelope and a unique source/event/destination row. Existing delivery flags, emitters, Group cleanup workers and user interface toasts remain independent. There is no historical SELECT or automatic backfill.
2. The source deploys producer/start.js with only its own restricted database connection. It exposes a TLS owner endpoint and runs the source relay. The Notification process has no producer database credentials. Auth's separate lifecycle destination uses migration 007.
3. Run producer/relay.js inside each source boundary with a restricted service transaction factory and fixed trusted search path. Call drain repeatedly. Each source/event/destination tuple owns attempts and a lease. The relay claims only notification-service rows. Other sinks need separate routing. A positive SubmitEvent reply acknowledges durable receipt. A lost reply retries the same identity. No private database access crosses service boundaries.
4. Notification commits a unique (source_service,event_id) envelope before acknowledging. Conflicting replays fail. Scheduled events wait until scheduled_for. Each event transaction resolves candidates, applies lifecycle and preferences and creates recipient rows, audit entries and jobs. Duplicate recipient IDs collapse. Unique recipient/dedupe_key and notification/channel/subscription_scope protect fan-out. In-app state commits immediately. External channels have separate jobs per device or mailbox. Inbox rows created solely for other channels are hidden.
5. Workers claim with SKIP LOCKED, UUID tokens and 30-second leases. Source and inbox retry up to eight attempts, channel jobs six. Backoff is exponential with jitter and a 900-second base cap. Expired leases can be reclaimed. Completion checks the current token and database clock. Retryable errors roll back processing. Terminal jobs require operator review. Quiet-hour deferral checks again in 60 seconds without consuming retry budget. External calls are at least once. A crash between provider success and commit can repeat a send.
6. Each authenticated SSE connection rechecks identity and current access, polls committed state every three seconds and emits an opaque revision plus unread count. A fresh connection gets a snapshot. Clients refetch the durable feed. No Redis dependency or cross-process emitter. Intermediate revisions can coalesce. Full-feed filtering and per-item authorization need batching and load testing before scale-out.

## Trust boundaries

The HTTP controller verifies a bearer through Supabase and checks Auth CheckUserStatus via TLS. User transactions set transaction-local recipient scope. Service transactions alone read jobs, lifecycle and event state. Do not expose SQL access or allow arbitrary session settings to callers. The runtime login must inherit notification_app, have no owner, superuser or BYPASSRLS rights, and use a dedicated pool. Treat the pool and service-scope setting as trusted infrastructure.

Set NOTIFICATION_OWNER_CHECKS_ENABLED=true only when all required owners are available. The default is deny. The built-in resolver batches up to 200 stable event IDs per source. It compares event type, resource type, resource UUID and group UUID with the original source envelope. For group data, it verifies Group CheckMembership with the authenticated recipient bearer, plus Group owner's CheckContext for membership generation and join time. Group invitation ownership uses the recipient's confirmed Supabase contact. The Group owner verifies the JWT before matching and never returns contacts. No other owner receives the bearer. The optional legacy module is for isolated integrations only.

Group events are staged until a signed-in feed, unread or stream request can authorize them. A poll matches at most 200 eligible staged rows. notification_matches records each evaluated recipient/event once, including suppressed rows. In-app visibility and queued deliveries recheck current access. Direct messages and Auth alerts can run without a group session. Scoped email and push jobs require an active request and may wait while offline. Do not relax JWT rules to reduce that delay. Errors fail closed. Large wildcard invitation and Location populations require load tests for match-table growth and long catch-up queues before rollout.

## Data and retention

Notification migrations 001 and 002 define notification_service.schema_migrations, notification_templates, notification_inbox_events, notifications, notification_preferences, notification_delivery_jobs, push_subscriptions, notification_audit_logs and account_lifecycle_state/events. All nine mutable business tables use forced RLS. Templates and migration history are read-only to notification_app. Feed, unread, category, expiry, job and lease indexes are local. No cross-schema foreign keys.

Template retention ranges from 14 to 180 days after materialization. Expired rows leave the feed immediately. Schedule notification_service.prune_expired_notifications(500) in service scope to remove expired jobs then rows. Revocation overwrites endpoint and key material. Suspension cancels pending jobs and revokes subscriptions. Restoration requires a higher version and a fresh subscription. Deletion additionally archives the inbox, clears preferences and permanently fences restoration. Lifecycle receipts, dedupe envelopes and immutable audit references are retained pending owner-approved minimization and retention rules. No automatic purge of those tables. Review before production.

## Approved deployment sequence required before activation

1. Obtain service owners' approval, take schema/trigger backups and test restore. Confirm current release schemas and RLS. Keep HTTP exposure, producer flags, delivery workers, capture triggers and Auth destination disabled. No deployment was performed.
2. In Notification apply migrations/001_create_notification_tables.up.sql, 002_notification_rls_and_role.up.sql, 003_protect_devices.up.sql, then 004_scoped_fanout.up.sql in order. Use the migration owner. Migration 003 refuses unprotected active registrations. Revoke or migrate any old subscriptions under separate approval first. Provision the runtime login with notification_app privileges only. Review retention of matches, audit metadata, dedupe keys and tombstones.
3. Auth requires existing 003, 005 and 006 before 007_proposed_notification_lifecycle_destination.sql. Leave the notification destination disabled. Never replace those migrations or replay existing lifecycle rows.
4. For each row below use a separate owner transaction. Set LOCAL search_path to exactly the listed trusted schema. Apply services/notification-service/producer/install.sql, the indicated capture file, then grants.sql. Do not grant CREATE on that schema to untrusted roles. Confirm each trigger is disabled before committing. These scripts are additive first installs. They are outside the normal service migration runners.

| Owner schema | Source dependencies exercised locally | Capture file and trigger names |
|---|---|---|
| public (Auth) | profiles, auth.users, Auth 001/003/005/006/007 | auth.sql, notify_account and notify_security |
| group_service | Group 001-003 | group.sql, notify_group, notify_invite and notify_membership |
| messaging_service | Messaging ledger and 001-004 | messaging.sql, notify_message |
| location_service | live_locations, location_pins and Location 001 | location.sql, notify_pin and notify_sharing |
| expense_service | Expense 001-005 | expense.sql, forward_new_expense |
| payment_service | Payment 001-003 | payment.sql, forward_new_payment |

5. Provision one isolated login per notification_relay_<schema> NOLOGIN role. Restrict each login to its own source and required columns. Review existing grants and policies, especially managed Auth default privileges, trigger ownership, Group contact access and Location membership IDs. GoTrue hook installation needs explicit managed-provider approval. A failed trigger can abort a source transaction. Verify permissions and latency with staging owner roles.
6. Configure verified TLS using the [direction matrix](NOTIFICATION_SERVICE_API.md), no public gRPC exposure, dedicated DB TLS CAs and read-only secrets. Install the device key per [provider setup](NOTIFICATION_PROVIDER_SETUP.md). Configure Notification Supabase URL and publishable key, Auth and Group hosts, CORS, loopback REST proxy and streaming timeouts. Provide a separate internal listener and approved routing for each owner. The existing Notification Dockerfile packages src only. Owner packaging and network routing are separate deployment gates.
7. In each producer boundary supply NOTIFICATION_SOURCE (wire name), OWNER_DATABASE_URL without query options, OWNER_DB_CA_PATH, OWNER_BIND_HOST, GRPC_TLS_CERT_PATH and GRPC_TLS_KEY_PATH. Group owner also needs its own Supabase verifier. For a no-consumption readiness rehearsal, set NOTIFICATION_OWNER_GRPC_ENABLED=true and keep NOTIFICATION_PRODUCER_ENABLED=false; this binds the authenticated owner listener without polling or draining the source queue. Keep all old dispatchers running. Set NOTIFICATION_OWNER_CHECKS_ENABLED and NOTIFICATION_GRPC_ENABLED on Notification, and keep lifecycle, event, delivery and offline processing disabled. Verify each owner readiness check and Auth CheckUserStatus, Group CheckMembership and source decisions end to end. A separately approved producer rehearsal also needs NOTIFICATION_GRPC_CA_PATH and the directional relay key; enable NOTIFICATION_PRODUCER_ENABLED only after confirming the queue is empty.
8. Enable NOTIFICATION_LIFECYCLE_ENABLED, AUTH_LIFECYCLE_NOTIFICATION_ENABLED and the Auth destination in a coordinated window. Verify active, suspended, restored and deleted users before proceeding. Approve current membership, opt-in, category and producer semantics. Enable NOTIFICATION_EVENT_WORKER_ENABLED and NOTIFICATION_DELIVERY_WORKER_ENABLED in the target test environment, then explicitly enable capture triggers one owner at a time. Do not backfill. Verify queue depth, terminal failures, lease timeouts, membership revocation and encrypted subscriptions. Set VITE_NOTIFICATION_URL only for approved origins. Live provider rollout requires a separate review.

## Rollback

Disable only the new capture triggers first. Disable the Auth notification destination, drain or quarantine in-flight deliveries, then turn off the corresponding sender and lifecycle flags. Disable UI, workers and owner processes. Preserve existing outboxes and all other destinations. For removal, run producer/rollback.sql with each original single-schema search path after reviewing dependencies. It removes the new capture triggers, trigger function, read policies and relay table privileges, while retaining the destination queue, helper, roles and data for recovery. Reinstall requires review of retained objects. Keep Auth 007 disabled in place. Restore backups through the database owner if necessary. Notification down scripts 004, 003, 002, 001 in descending order are for disposable databases only. They discard data.

## Verification and performance

Selected local runs passed 21 Notification tests, 56 service regressions and 22 frontend tests. No skips in those runs. Run node --test --test-concurrency=1 tests/local.test.mjs tests/owners.test.mjs tests/peers.test.mjs from notification-service. CU_TEST_PORT must point at a new disposable loopback PostgreSQL 17 instance with the test-only settings in the files. CU_TEST_TLS must point to temporary public grpc-node server1.pem, server1.key and ca.pem test fixtures. Never install those fixtures outside tests. The browser harness in frontend/member-app/tests/notification-browser.mjs uses Playwright Core and installed Chrome. It validates the real shell and center with a synthetic session, local API and PostgreSQL. It captures navigation targets rather than launching connected financial services. No real permissions or sends.

The owner suite loads checked-in migrations and restricted roles, including source triggers and rollback. This repository lacks base GoTrue, profiles and Location DDL. The test supplies those tables from field contracts. Group 004-018 and a complete Supabase installation were not reproduced. Tests cover TLS lanes and owner SQL separately. This is not a six-container live acceptance run.

Run node tests/benchmark.mjs with the same disposable PostgreSQL port. One Windows localhost sample used two Node processes, 16 concurrent recipients and 1,000 notifications each, three-second polling, separate pools and synthetic owner and identity decisions. All counts recovered after reconnect.

| Operation | p50 ms | p95 ms |
|---|---:|---:|
| First SSE snapshot | 388 | 455 |
| First list page | 227 | 248 |
| Opposite-process read-all to SSE | 2890 | 2920 |
| Reconnect | 186 | 193 |

With 16 observations nearest-rank p95 is the maximum. A limited feed EXPLAIN selected idx_notifications_feed. The live request still scans visible references for exact authorized counts and cursor handling. Compact SSE reads omit title and preview. A thousand single-source rows in one group require five Resolve batches, five CheckContext batches and one CheckMembership per poll plus identity checks. The benchmark runs that batching logic in memory without network latency. With measured cross-device latency within one poll, retain PostgreSQL SSE for local testing. Benchmark actual owner calls, wildcard queues and connection limits before scaling. Redis was not introduced.

## Phase 13.2.1 readiness review, 2026-12-31

**Hold deployment.** This checkpoint supersedes earlier rollout assumptions. Branch feature/notification-service at d17a3c8 had 12 tracked edits and untracked implementation files on arrival. No recoverable Notification tree in HEAD. The canonical proto, Notification Dockerfile, .dockerignore, .gitignore, .env.example and package.json were empty. The service proto and Auth client copy survive. Notification src/config and src/utils were empty. Recover the original files and SQL listed below from owner history before building. Do not send this context to a builder. Require exclusions for node_modules, .env*, certs, private material, dumps and test fixtures, non-root runtime, immutable image digest and secret-free layer inspection.

### Direct read-only baseline

Verified direct IPv6 with the project CA, hostname verification, PostgreSQL 17.12, pg_stat_ssl TLS 1.3, owner identity and repeatable-read read-only transaction. No pooler. Counts are point-in-time observations, not a recovery snapshot.

| Schema | Tables | RLS | Forced | Policies | Functions | User triggers | Table grants |
|---|---:|---:|---:|---:|---:|---:|---:|
| auth |27|16|0|0|4|1|183|
| public |8|8|0|1|14|4|107|
| group_service |13|13|0|0|22|6|123|
| location_service |2|2|0|1|1|0|22|
| messaging_service |8|7|0|15|7|0|103|
| expense_service |10|9|9|12|5|4|93|
| payment_service |11|10|10|15|6|3|103|

Follow-up SHA-256 fingerprints over ordered JSON rows in these schemas, excluding internal triggers and role secrets. Recompute before and after on the same restored instance, filtering approved additions. Raw definitions stay private.

- Policies (44) c58ee6719259ec0f178c2cbf5f6ded2919da2ac12ef6dac65b259c2767e45729
- Table grants (734) 422208f91032b09933b9cc917eb29064b34c313bf71e43868cfb13f660a70f84
- Triggers (18) f7320d687ef5ff83d40b7e3679e3fef7fce7443ca5bc933293e1fe49a2a31556
- Functions/procedures (59) 79f3f6686e244151dbf1542f6ed9802dd210e39eb93a1c2c68313a604e2af79e

Auth schema_migrations has 85 entries through 20261116120000. Messaging 001-004, Expense 001-005 and Payment 001-003 are present. No supabase_migrations namespace or other scoped schema_migrations tables found. The managed Auth ledger does not establish app migration 007. Neither destination constraint nor claim routine includes Notification. No destination row exists. Expense, Group, Messaging and Payment are enabled, Location disabled. No notification_service, notification_app, relay roles, notification_destinations or notification_matches. Expense, Messaging and Payment app roles have LOGIN without superuser, BYPASSRLS, CREATEDB or CREATEROLE.

Lifecycle events/deliveries 12/33, Expense/Payment outbox rows 27/23, settlements 5 and payment transactions 2. Compare record digests as well as counts on restore. No writes made.

Managed auth.users has UUID id, varchar email and encrypted_password, text phone and timestamptz confirmation and last-sign-in fields. Its existing on_auth_user_created trigger stays untouched. public.profiles has UUID id, text email/status and timestamptz suspended_at with two admin safeguards and two lifecycle triggers. Only profile restoration is proposed in auth.sql. Never attach its synthetic password/sign-in branch to GoTrue. Those events need supported Auth-owner signals. The optional contact projection needs separate managed-owner review, including default EXECUTE grants and resistance to arbitrary subject queries.

### SQL review and installation boundaries

Missing and unhashable here are 001_create_notification_tables.up.sql, 002_notification_rls_and_role.up.sql and Auth 007_proposed_notification_lifecycle_destination.sql. No substitution from earlier migrations. Run 001 through 004 only as Notification migrator and 007 only as Auth migrator after restore. Each producer needs a separate transaction with a single trusted schema in search_path, install.sql then its own capture script then grants.sql. Auth uses public, Group group_service, Messaging messaging_service, Location location_service, Expense expense_service and Payment payment_service. Exclude offline-auth-projection.sql from the base rollout.

Nine capture triggers have explicit DISABLE statements. Installation must commit atomically to avoid a capture window. No historical insert-select found. Envelope construction uses event/version/source, actor, group, resource and candidate identifiers, type and time. Keep message bodies, contact data, credentials, device data, coordinates, amounts, payment references and raw payloads out. IDs still require access controls. Static inspection cannot prove runtime safety.

**Replay is blocked.** Unconditional table, function, trigger and policy creation requires an owner-specific checksum ledger and drift rejection. Verify rollback of intentionally failed statements inside each transaction. Test first install, unchanged replay, disable, rollback and reinstall on restored data. Compare old privileges, policies, role memberships, lifecycle and financial records. Require zero history generated and a disabled Auth destination. Test real restricted logins, negative cross-owner reads and sensitive-field canaries before approval.

### Packaging

The notification-review profile proposes seven additional containers with one long-running Node process each. One notification-service runs src/server.js with REST, gRPC and in-process event and delivery loops. Six run producer/start.js with relay and owner listener. A verified 12-container base would total 19. No separate Redis, database or worker container. The existing Auth process would need its lifecycle client deployed separately.

Notification joins external circleup-network and the project owners bridge. Owners join only the latter, with outbound verified DB access and Group verifier egress. Only REST maps 127.0.0.1:5008 to 5008. TLS notification-service:50058 stays internal. Separate network namespaces allow all six listeners to bind 0.0.0.0:50158 without collisions or host publication. No host networking. Shared bridge peers can reach listeners, so authenticate every RPC. Server DNS SANs must match notification-service and notification-{auth,group,messaging,location,expense,payment}-owner individually. Existing Auth and Group peer SANs remain auth-user-service and group-service. Each process owns its own read-only private key and leaf certificate under /run/notification with the shared CA trust anchor. No CA key in containers.

Use seven distinct restricted logins. Notification inherits notification_app only, including SELECT and INSERT on notification_matches under forced RLS. Verify remaining grants against recovered 002. Each relay inherits only notification_relay_<owner schema> NOLOGIN with schema USAGE, SELECT on its destination queue and UPDATE only on status, attempts, lease_token, lease_expires_at and next_attempt_at. No ownership, DDL, replication, role administration, superuser or BYPASSRLS. Source column lists are in grants.sql. **Do not approve those grants as written.** Its policy accepts any nonempty caller-set user setting, allowing broad reads including membership and invitations. Replace direct access with scoped event-bound decisions and test effective permissions including inherited and default grants. Review public schema CREATE privileges and queue RLS before installation.

Readiness runs src/readiness.js every 30s with 8s timeout and three retries. It checks DB trust, role/table access, TCP and Notification HTTP health. Require separate verified TLS RPC probes, negative identity checks, database-side TLS, queue progress and disabled flags before exposure. Candidate circleup-notification:phase1321-candidate is unbuilt. No verified rollback digests. Pin current owner images before change. First-install rollback removes only the seven additions after disabling intake and draining leases. See TWO_DAY_RECOVERY.md.

### Local SQL checksums (SHA-256, raw bytes)

| File | Digest |
|---|---|
| 003_protect_devices.down.sql | 0bd67ae232a5067401fcfdbe0975b99fc7c1683a61e6acf7e78bc09a4492117a |
| 003_protect_devices.up.sql | fc6adf69b7f9fbdac6b8ef4ade1958ab406bb9c052374941a13fb5f212941664 |
| 004_scoped_fanout.down.sql | 1b0283876f09479cf6002dda9e258b3b3c7aec60702080664000a60fd2af134d |
| 004_scoped_fanout.up.sql | 5a489a9427f4b954d5832cce0ffb1ab25389598ea4155dee228a24527d2dcac4 |
| auth.sql | 436c81d62208a3230f8c2d145da664979e594061b044b15be47d4d08ea88238b |
| expense.sql | 6f1ba2c2529b29ec8792e63ebd74a643f8035c57c655eb562514098cf78e2a2d |
| grants.sql | 9ec427eb10c141ab258aa0e6161893db12dedc9408b5ccd6b6d5a65b84390c21 |
| group.sql | d5752c590106bcaf3cb776452c08088c049c6b413fcd70dd1904bcb9d8d1a387 |
| install.sql | 38d1757fc50a6a8ef6d6ce7a4a46b6399e0ad5f7e3c4b8ed82f868244fe72efb |
| location.sql | ce7d44b4d9782d4428b7929955d014e0319a5f5f74c35a20001d305269ddb0e9 |
| messaging.sql | f235c8276f4c79bab45fa086add40d3e7b041be11facf57c500504d76aa40597 |
| offline-auth-projection.sql | 8e3e649084e32f5343daced0567f78fbdb08a4efa9f8ced262030f9af4d459f1 |
| payment.sql | b8b434e96ead813cb25f959d105b8886749f3f9235de8e65cd573abb1e1070d3 |
| rollback.sql | 0ffaf197c8e7959bd12a8aad1771436994db7d3749cd878bf737fea7f12c9e90 |

## Phase 13.2.1B - checkpoint and rehearsal boundary

[Commit inventory and SQL SHA-256 values](NOTIFICATION_CHECKPOINT_1321B.md) cover the 92-path local checkpoint 925624cff93e4d205b2fc7d018cd50824db7f4be. The role matrix above remains the candidate. No database-owner confirmation was received for a new shared copy. No archive, restored-schema acceptance or live rollout is claimed.

The proposed total is 19 containers. Keep the 12 existing identities, add one notification-service with in-process workers and six notification-{auth,group,messaging,location,expense,payment}-owner processes. Each server requires its own CA-verified leaf and private key with the exact service DNS SAN. Only localhost REST 5008 is published. Use 50058 on the internal service network and isolated per-container 50158 listeners on the owners bridge. Do not publish gRPC or add Redis.

A separate instrumented replay of the local and owner suites passed 32 already-counted cases. On temporary PostgreSQL 17, 66 completed loopback TLS owner calls had nearest-rank p50 10.88 ms, p95 71.33 ms and max 98.41 ms. These include negative decisions and exclude RPC errors. Two synthetic SSE clients on separate processes both observed the update 266.62 ms after concurrent submission began. Fixture polling is 100 ms. Two worker ticks after making the failed job immediately due took 100.67 ms including mock sends. This excludes lease waiting and retry backoff. Point samples of pg_stat_activity showed five client backends during SSE and seven in the owner fixture at its final check, including the observers. These are single-run samples, not pool sizing, peak load or full-schema results.

The next rehearsal must restore into a private PostgreSQL 17 environment with outbound access blocked and no external integrations. Compare all application catalog objects, ledgers, role grants, row counts and financial/lifecycle record fingerprints. Explicitly check Group 004-018, actual membership generations, managed Auth compatibility, default grants, verifier and projection ownership. Rehearse only against disposable data. Keep the live gate closed until every discrepancy is explained and approved.
