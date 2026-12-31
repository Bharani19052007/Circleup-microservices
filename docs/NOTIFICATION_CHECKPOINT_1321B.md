# Phase 13.2.1B checkpoint inventory

Local commit 925624cff93e4d205b2fc7d018cd50824db7f4be on feature/notification-service. Its parent and the remote develop head at preflight were d17a3c838150e3f7c155175ff5811953e4880b2d. The report and this inventory were created after the checkpoint and remain outside it.

## Migration and SQL fragment inventory

SHA-256 over the exact Git blob bytes of all 24 SQL files, including down scripts, optional projection and rollback. Use the versioned runners for installation. The list is sorted by path, not execution order.

~~~text
594cea759e76ca5c571f1bb02b530fa602f8f26ea1faeba3b997b0f0dfc4fba9  services/auth-user-service/migrations/007_proposed_notification_lifecycle_destination.sql
39d10cb6d1729ffa4304f7b89012a8a4dd596570fb8d80693bc0b08aa3ec37b0  services/notification-service/migrations/001_create_notification_tables.down.sql
a5c761dafe1399cbc7d9c2cfafee47784813e9d9bda6d146d613a6fff1731537  services/notification-service/migrations/001_create_notification_tables.up.sql
cd96eec050859de006a9e99f12b77671d04fb6e132dd1e650fe9dcb348da173c  services/notification-service/migrations/002_notification_rls_and_role.up.sql
0bd67ae232a5067401fcfdbe0975b99fc7c1683a61e6acf7e78bc09a4492117a  services/notification-service/migrations/003_protect_devices.down.sql
fc6adf69b7f9fbdac6b8ef4ade1958ab406bb9c052374941a13fb5f212941664  services/notification-service/migrations/003_protect_devices.up.sql
1b0283876f09479cf6002dda9e258b3b3c7aec60702080664000a60fd2af134d  services/notification-service/migrations/004_scoped_fanout.down.sql
5a489a9427f4b954d5832cce0ffb1ab25389598ea4155dee228a24527d2dcac4  services/notification-service/migrations/004_scoped_fanout.up.sql
57a78845468aea26df76dbccb5eaa416635b1bc08e62a5f3f315b9e0c04fb456  services/notification-service/producer/auth.sql
b81a7ff3408b18d80f918cacae9f0a07a499b4fa1f51417921fd99259ad462d8  services/notification-service/producer/decisions/auth.sql
b10707094521c7f581e72b8a2284429572620f274eb1a66b3ea3556414625dca  services/notification-service/producer/decisions/expense.sql
bac36cfd7ff44a9d2e3eb5b787db5506ed49e2f40c78c68d056d0bbbe40e38bf  services/notification-service/producer/decisions/group.sql
b140d2a720f0cc0832cb46d0aef238a5f0dbbff9a5d1e7e900287fe3d7e0189a  services/notification-service/producer/decisions/location.sql
7113230012e449e4b4a23b953766aa992acc05190570716e5ffa748018288944  services/notification-service/producer/decisions/messaging.sql
13bef976f9ab69cc27a5a1c6a178398c92418ded894cc79c75b7385e62700a16  services/notification-service/producer/decisions/payment.sql
4766b49ee73d864bca1605450fe3de3cccb7d7370a2358e713474fc2bdc2072d  services/notification-service/producer/expense.sql
39294d6bdb4d09bd65ab7a0e31649ea9910b4bca0516bb5af06c5dfee2cb4514  services/notification-service/producer/grants.sql
6e0ad832d919ba4e1a75fc9bb3ef052a77a133d90a01a2d61d28fea344e9a2fe  services/notification-service/producer/group.sql
b88db6e1e400523314ce147ac4b0999324548cf9f04c6e453e909b32341e8a02  services/notification-service/producer/install.sql
12bc9031a53fd92598e82dd826baa397ce34e4ee1d6f9ce23c0d6e2fff11998b  services/notification-service/producer/location.sql
dd0b3f2a2bfc94f37c7dcf4915a375108107b319828ce633555525aae0883402  services/notification-service/producer/messaging.sql
0d0a2fdd503e79d2b0d6ad4b31372985c51329bcfb42d367f77560ee199d84a3  services/notification-service/producer/offline-auth-projection.sql
18477a3a8c17c8c0a36a7e105cfbe54c0ecc982e8540be9d78fc6112e809c63a  services/notification-service/producer/payment.sql
0c4f89d882d4a52f2fba5c1e59eafc9196eb056cf88f9f2c555e7def794cf2dc  services/notification-service/producer/rollback.sql
~~~

## All 92 changed paths

~~~text
compose.notification.yaml
docs/NOTIFICATION_ARCHITECTURE.md
docs/NOTIFICATION_PROVIDER_SETUP.md
docs/NOTIFICATION_SERVICE_API.md
docs/PROJECT_STATUS.md
docs/TWO_DAY_RECOVERY.md
frontend/member-app/public/notification-worker.js
frontend/member-app/src/features/expenses/components/GroupExpensesDrawer.jsx
frontend/member-app/src/features/notifications/NotificationCenter.jsx
frontend/member-app/src/features/notifications/destination.js
frontend/member-app/src/features/notifications/unbind.js
frontend/member-app/src/features/payments/components/GroupPaymentsDrawer.jsx
frontend/member-app/src/features/settings/components/SettingsView.jsx
frontend/member-app/src/layouts/AppShellLayout.jsx
frontend/member-app/src/pages/WorkspacePage.jsx
frontend/member-app/tests/notification-browser.mjs
frontend/member-app/tests/notifications.test.mjs
proto/notification.proto
services/auth-user-service/migrations/007_proposed_notification_lifecycle_destination.sql
services/auth-user-service/src/grpc/client/notification.client.js
services/auth-user-service/src/grpc/client/notification.proto
services/auth-user-service/src/grpc/grpc.auth.js
services/auth-user-service/src/grpc/grpc.server.js
services/auth-user-service/src/services/lifecycleOutbox.js
services/group-service/src/grpc/grpc.auth.js
services/group-service/src/grpc/grpc.keys.js
services/notification-service/.dockerignore
services/notification-service/.env.example
services/notification-service/.gitignore
services/notification-service/Dockerfile
services/notification-service/migrations/001_create_notification_tables.down.sql
services/notification-service/migrations/001_create_notification_tables.up.sql
services/notification-service/migrations/002_notification_rls_and_role.up.sql
services/notification-service/migrations/003_protect_devices.down.sql
services/notification-service/migrations/003_protect_devices.up.sql
services/notification-service/migrations/004_scoped_fanout.down.sql
services/notification-service/migrations/004_scoped_fanout.up.sql
services/notification-service/package-lock.json
services/notification-service/package.json
services/notification-service/producer/auth.sql
services/notification-service/producer/decisions/auth.sql
services/notification-service/producer/decisions/expense.sql
services/notification-service/producer/decisions/group.sql
services/notification-service/producer/decisions/location.sql
services/notification-service/producer/decisions/messaging.sql
services/notification-service/producer/decisions/payment.sql
services/notification-service/producer/enqueue.js
services/notification-service/producer/expense.sql
services/notification-service/producer/grants.sql
services/notification-service/producer/group.sql
services/notification-service/producer/install.sql
services/notification-service/producer/location.sql
services/notification-service/producer/messaging.sql
services/notification-service/producer/migrate.js
services/notification-service/producer/offline-auth-projection.sql
services/notification-service/producer/offline.js
services/notification-service/producer/owner.js
services/notification-service/producer/ownership.js
services/notification-service/producer/payment.sql
services/notification-service/producer/relay.js
services/notification-service/producer/rollback.sql
services/notification-service/producer/start.js
services/notification-service/src/authority.js
services/notification-service/src/config/db.js
services/notification-service/src/config/migrate.js
services/notification-service/src/config/migrationGuard.js
services/notification-service/src/controller.js
services/notification-service/src/grpc.js
services/notification-service/src/offlineDecision.mjs
services/notification-service/src/ownerContract.js
services/notification-service/src/proto/auth.proto
services/notification-service/src/proto/group.proto
services/notification-service/src/proto/notification-owner.proto
services/notification-service/src/proto/notification.proto
services/notification-service/src/providers.js
services/notification-service/src/readiness.js
services/notification-service/src/repository.js
services/notification-service/src/resolve.js
services/notification-service/src/server.js
services/notification-service/src/service.js
services/notification-service/src/utils/errors.js
services/notification-service/src/utils/grpcUtils.js
services/notification-service/src/vault.js
services/notification-service/src/worker.js
services/notification-service/tests/benchmark.mjs
services/notification-service/tests/local.test.mjs
services/notification-service/tests/offlineDecision.test.mjs
services/notification-service/tests/owner-process.mjs
services/notification-service/tests/owners.test.mjs
services/notification-service/tests/peers.test.mjs
services/notification-service/tests/replica.mjs
services/notification-service/tests/restricted-owners.mjs
~~~
