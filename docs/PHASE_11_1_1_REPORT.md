# Phase 11.1.1 ? Expense integration and security hardening

**Gate 1 complete locally ? 2026-12-30 ? CircleUp-Team / develop**

CU-09 **Done** | CU-16 **None** | CU-90 **Done** | CU-91 **Done** | CU-92 **Partial** | CU-71 through CU-75 **Pending live acceptance**.

## Scope and security

- Group admits only Expense to CheckGroupMemberships. It verifies the service key, JWT identity and membership, then fetches up to 100 participants scoped by group. Expense checks all IDs, including the payer, and rejects removed or missing members. CheckMembership keeps its actor-only contract.
- All group-scoped Expense REST actions require EXPENSE_SPLITTING. Missing configuration fails closed. Creation, creator/owner edits and voids, participant settlement authorization and recipient confirmation remain separate decisions.
- [Peer matrix](EXPENSE_ARCHITECTURE.md) lists all five key names and allowed methods. Group has a read-only Expense client. Auth dispatches lifecycle events only when opted in. All peer credentials remain unprovisioned. Group proto matches five local copies. No Media business logic or Messaging schema changes.
- Chat cards are group-bound UUID references. The authenticated API loads a minimal projection under group RLS. The UI ignores forged titles and amounts, handles loading, unavailable and access denied, and invalidates via authorized long polling. Details reads on the transaction client are sequential.
- Expense writes the audit entry and event in the same transaction as the business change. Receipt removal unlinks metadata, preserves history and leaves the Media object alone. A repeated attachment returns 409. The dispatcher uses SKIP LOCKED, expiring leases, token fencing, backoff and terminal failures. See the [API contracts](EXPENSE_SERVICE_API.md).
- Auth 005 widens two checks and three RPCs, registers Expense disabled and preserves existing settings on replay. An expired, absent or superseded lease cannot mark a delivery. Account versions serialize per user. Duplicate and stale events never erase ledger rows.

## Evidence

| Check | Result | Coverage and limits |
| --- | --- | --- |
| Expense | 11/11 | Unit, REST, PostgreSQL, invalidation and loopback gRPC with actual Group and Auth clients and a stub Expense implementation |
| Auth | 51/51 | Lifecycle, method isolation, rejection and fault handling |
| Group | 100/100 | Includes batch bounds, wrong caller, actor mismatch, invalid ID and missing membership with simulated auth and database |
| Media | 8/8 | Windows-compatible test imports, restricted Expense access and denial of delete |
| Messaging | 28/28 | Dedicated PostgreSQL 17 and Redis 7 containers. The test named PostgreSQL 18 ran on 17. |
| Member App | 17/17 | Card parser and existing tests. Lint and Vite production build exited 0 with a bundle-size warning. No browser or live user acceptance. |
| Compose | Passed | Default and standalone Expense config validation. Expense used placeholder certificate directories, so mounts and credentials are unverified. |
| Repository | Passed | git diff --check and whitespace check on this inventory. Pattern scan of 193 changed/untracked text paths found 16 candidates, all documentation markers or test fixtures. No confirmed secrets. This was a heuristic working-tree scan, not a historical audit. |

Final suite total **215 passed, 0 failed, 0 skipped** across separate runs. Local loopback tests used temporary directly trusted self-signed leaves with SAN verification. The test-only Node preload tests/expense-direct-trust.cjs replaces the fixture CA signing step. Auth wrong-trust tests use an unrelated root. No CircleUp CA access, chain verification against the production CA, deployment or live integration is implied.

### Disposable migration rehearsal

- Expense PostgreSQL 17 applied 001, 002 and 003, replayed 002 and 003, rolled back 003 ? 002 ? 001 before historical removals, and rebuilt the schema. With removal history present, 003 correctly blocked downgrade. The restricted role could not delete financial records, rewrite outbox payloads or modify receipt names. Group transactions could not mark deliveries. Tests exercised group isolation, balance conservation, immutable audit rows, competing settlements, duplicate requests, seven required event types, two workers, retry delay and lease recovery.
- Auth used a separate database in the temporary PostgreSQL instance, with a minimal profiles table and placeholder roles. Applied 003 then 005 twice. Verified default-off registration, claim exclusivity, failure/backoff, null and stale token rejection and successful acknowledgment. Expense verified replay, stale versions and preservation after DELETED. This did not rehearse Auth 001, 002 or OAuth 004, a populated Supabase upgrade, or an Auth downgrade.
- No shared database migrations, live credentials, CA signing, personal accounts, payments, notifications service, deployment, Git commits, pushes or merges. The local workbook was untouched. Temporary database and Redis fixtures were removed. All ten original container IDs remained running.

## Remaining blockers

- Verify the real group feature rows, role grants, platform authentication, CA trust chain, deployed allowlists and environment routing. There was no shared-data access. Auth 005 requires token-aware consumers for every destination. Review those before rollout.
- The local revision channel is single-process. Delivery is at least once. Recent IDs are suppressed locally, and first subscription refreshes state after restart. Multiple replicas or a future notification consumer need independent durable delivery tracking and downstream idempotency. No external payment integration was added.
- The starting worktree already contained substantial teammate changes. During read-only inspection several partial Expense files disappeared, including Auth 005, Expense 003, the dispatcher and peer clients. The functionality was reconstructed against the remaining local sources. The inventory covers files written during this pass. It excludes unrelated pre-existing changes and unchanged proto mirrors.

## Pending approvals

The repository lists approval categories without assigning numbers. The following numbering is proposed for this handoff. Each decision is separate and remains pending.

| Gate | Who approves | Exact scope |
| --- | --- | --- |
| 2 | Database owners for Expense and Auth | Name the target, backup, rollback point and window. Approve Expense 001, 002 and 003 in order, provision the restricted expense_app login privately, verify Auth 003 prerequisites, then apply Auth 005 with Expense disabled. Verify schema versions, RLS, grants and existing destination settings. Stop on unexpected state. |
| 3 | Security and CA owners | Authorize a private Expense server key and certificate with DNS SAN expense-service and serverAuth, signed by the CircleUp CA. Provision five independent 64-hex directional values for the key names in the architecture table. Approve private distribution, read-only mounts, rotation and CA/SAN verification. |
| 4 | Auth, Group, Media, Expense, Member App and operations owners | Approve specific versions, service configuration, protected endpoints, rollout window, rollback images and exactly which containers may be restarted or recreated. Deploy peer permissions and shared contracts, configure the Expense API URL and internal TLS, explicitly enable Expense gRPC, verify readiness and negative permissions. Leave lifecycle delivery disabled. |
| 5 | Product, QA, data and service owners | Authorize named test accounts and groups, disposable fixtures, exact mutations and cleanup. Confirm EXPENSE_SPLITTING enabled and disabled cases. Approve enabling the Auth expense destination and dispatcher together for the agreed environment. Test owner/member/removal, actual account lifecycle on fixtures, populated receipts, concurrent manual settlements, balances, replay, reconnect and history retention. Require evidence and sign-off before changing CU-71 through CU-75. |

No gate implicitly authorizes personal accounts, payments, unrelated data changes or Git publication.

## Files written in this pass (49)

- `docs/EXPENSE_ARCHITECTURE.md`
- `docs/EXPENSE_SERVICE_API.md`
- `docs/PROJECT_STATUS.md`
- `docs/TWO_DAY_RECOVERY.md`
- `docs/PHASE_11_1_1_REPORT.md`
- `proto/group.proto`
- `services/group-service/src/grpc/expense.client.js`
- `services/group-service/src/grpc/group.grpc.controller.js`
- `services/group-service/src/grpc/group.grpc.repository.js`
- `services/group-service/src/grpc/group.grpc.service.js`
- `services/group-service/src/grpc/grpc.auth.js`
- `services/group-service/src/grpc/grpc.keys.js`
- `services/group-service/tests/grpc-contract.test.mjs`
- `services/auth-user-service/migrations/005_proposed_expense_lifecycle_destination.sql`
- `services/auth-user-service/src/grpc/client/expense.client.js`
- `services/auth-user-service/src/grpc/grpc.auth.js`
- `services/auth-user-service/src/grpc/grpc.server.js`
- `services/auth-user-service/src/server.js`
- `services/auth-user-service/src/services/lifecycleOutbox.js`
- `services/auth-user-service/tests/group-client.test.mjs`
- `services/auth-user-service/tests/location-client.test.mjs`
- `services/auth-user-service/tests/grpc-hardening.test.mjs`
- `services/auth-user-service/tests/lifecycle-outbox.test.mjs`
- `services/media-service/src/grpc/grpc.auth.js`
- `services/media-service/tests/grpc-integration.test.mjs`
- `services/media-service/tests/rest-authorization.test.mjs`
- `services/expense-service/.env.example`
- `services/expense-service/migrations/003_expense_outbox_and_receipt_events.up.sql`
- `services/expense-service/migrations/003_expense_outbox_and_receipt_events.down.sql`
- `services/expense-service/src/controllers/expense.controller.js`
- `services/expense-service/src/grpc/expense.server.js`
- `services/expense-service/src/grpc/group.client.js`
- `services/expense-service/src/repositories/expense.repository.js`
- `services/expense-service/src/routes/expense.routes.js`
- `services/expense-service/src/server.js`
- `services/expense-service/src/services/expense.service.js`
- `services/expense-service/src/services/outboxDispatcher.js`
- `services/expense-service/src/utils/grpcUtils.js`
- `services/expense-service/tests/expense-integration.test.mjs`
- `services/expense-service/tests/grpc-tls-contract.test.mjs`
- `services/expense-service/tests/postgres-rls-and-transactions.test.mjs`
- `frontend/member-app/src/features/chats/components/ChatWindow.jsx`
- `frontend/member-app/src/features/chats/components/MessageBubble.jsx`
- `frontend/member-app/src/features/expenses/components/ExpenseChatCard.jsx`
- `frontend/member-app/src/features/expenses/utils/splitMath.js`
- `frontend/member-app/src/pages/WorkspacePage.jsx`
- `frontend/member-app/src/services/expenseService.js`
- `frontend/member-app/tests/expense-math.test.mjs`
- `tests/expense-direct-trust.cjs`
