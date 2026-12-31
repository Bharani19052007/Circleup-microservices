# CircleUp Messaging Service — Architecture & Database Design Proposal

**Status:** Proposal (Design Phase Only — Awaiting Approval)  
**Target Directory:** `services/messaging-service/`  
**Proposed Ports:** REST / Socket.IO `5005` · Internal gRPC `50055` · Package `circleup.messaging.v1`

---

## 1. Executive Summary & Fit Within Existing Monorepo

CircleUp currently runs four Node.js (ES module) microservices communicating externally via Express REST (with Supabase JWT Bearer tokens) and internally over one-way TLS gRPC (`@grpc/grpc-js`) with directional 64-char hex `x-service-key` credentials on `circleup-network`:

| Service | Host Port | gRPC Port | Role in Messaging Ecosystem |
|---|---:|---:|---|
| `auth-user-service` | `5001` | `50051` | Issues/verifies user identity, `CheckUserStatus`, `GetUserDetails`, account deletion/suspension hooks |
| `group-service` | `3002` | `50052` | Authorizes group chats via `CheckMembership` / `CheckGroupPermission`, outbox cleanup on group/member deletion |
| `location-service` | `5000` | `50053` | Live coordinates & pins (referenced by location card messages; location payloads remain governed by Location Service) |
| `media-service` | `5004` | `50054` | Binary image uploads & pre-signed URLs (Messaging stores `media_id` + non-secret metadata; never buffers raw media) |
| **`messaging-service`** *(proposed)* | **`5005`** | **`50055`** | **Direct & group persistent chat, Socket.IO real-time delivery, read/delivery receipts, typing, presence, missed-message sync** |

On the frontend, `frontend/member-app/src/features/chats/chatTransport.js` already isolates chat storage behind an explicit boundary (`isRealTimeConnected: false`). Once `messaging-service` is implemented, `chatTransport.js` swaps from local preview persistence to REST (`:5005`) + Socket.IO without refactoring UI components.

---

## 2. High-Level Architecture Diagram

```text
                    +-------------------------------------------+
                    |      CircleUp Member App (React 19)       |
                    |   REST History / Read / Metadata + WS     |
                    +---------------------+---------------------+
                                          |
                          HTTPS / WSS     |  Authorization: Bearer <Supabase JWT>
                          (:5005)         v
                    +-------------------------------------------+
                    |         messaging-service (Node.js)       |
                    |  Express REST API + Socket.IO Server      |
                    |  Internal gRPC Server (:50055, TLS)       |
                    +--+----------+------------+-------------+--+
                       |          |            |             |
      TLS gRPC (:50051)|          | TLS gRPC   | PostgreSQL  | Optional Redis
      CheckUserStatus /|          | (:50052)   | Pool        | Pub/Sub + Presence
      GetUserDetails   v          v CheckMemb. v             v (Multi-replica only)
         +-----------------+  +-------------+ +-----------+ +------------------+
         |auth-user-service|  |group-service| |messaging  | | Redis (Optional) |
         +-----------------+  +-------------+ |PostgreSQL | | @socket.io/redis |
                                              +-----------+ +------------------+
```

### Technology Choices & Justification
- **Node.js + Express 5 + Socket.IO**: Matches all existing CircleUp services (shared utilities, Pino/JSON structured logging, JWT verification, gRPC/TLS patterns) and handles automatic HTTP long-polling fallback, room fan-out, acknowledgements, and connection recovery cleanly.
- **PostgreSQL (Supabase or dedicated Postgres)**: Relational integrity for `conversations`, monotonic per-conversation `seq`, idempotent `(conversation_id, sender_id, client_msg_id)` deduplication, keyset pagination, and atomic transactions.
- **Redis (`redis` + `@socket.io/redis-adapter`) — Conditional Only**: Single-container deployments run cleanly without Redis (`in-memory` Socket.IO rooms + rate limiters). Redis is introduced **only when `MESSAGING_REDIS_URL` is configured** to coordinate rooms, presence TTL sets, and distributed rate limits across ≥ 2 horizontally scaled `messaging-service` replicas. Kafka is intentionally omitted (PostgreSQL transactions + Group outbox + Socket.IO/Redis cover CircleUp's throughput cleanly without JVM/broker ops overhead).

---

## 3. Proposed Folder Structure (`services/messaging-service/`)

```text
services/messaging-service/
├── Dockerfile
├── .dockerignore
├── .env.example
├── package.json
├── migrations/
│   ├── 001_create_messaging_tables.sql
│   └── 002_messaging_transactions.sql
├── certs/                            # runtime mount only (never baked into image)
├── src/
│   ├── server.js                     # REST + Socket.IO + gRPC lifecycle & graceful shutdown
│   ├── app.js                        # Express app (Helmet, strict CORS, requestId, rateLimit, routes, errorHandler)
│   ├── config/
│   │   ├── db.js                     # pg Pool / Supabase admin client (stateless)
│   │   ├── supabaseAuth.js           # Stateless JWT verification client (AUTH_SUPABASE_URL)
│   │   └── redis.js                  # Optional Redis client & Socket.IO adapter setup
│   ├── middleware/
│   │   ├── auth.middleware.js        # Bearer JWT + AuthService.CheckUserStatus
│   │   ├── participant.middleware.js # Validates participant/group access per conversation
│   │   ├── rateLimit.js
│   │   ├── requestId.js
│   │   └── error.middleware.js
│   ├── routes/
│   │   ├── health.routes.js
│   │   ├── conversation.routes.js
│   │   └── message.routes.js
│   ├── controllers/
│   │   ├── conversation.controller.js
│   │   └── message.controller.js
│   ├── services/
│   │   ├── conversation.service.js
│   │   ├── message.service.js
│   │   ├── receipt.service.js
│   │   └── presence.service.js
│   ├── repositories/
│   │   ├── conversation.repository.js
│   │   ├── message.repository.js
│   │   └── receipt.repository.js
│   ├── socket/
│   │   ├── index.js                  # Socket.IO init, JWT handshake auth, rate limiting, adapter attach
│   │   ├── handlers/
│   │   │   ├── conversation.handler.js
│   │   │   ├── message.handler.js
│   │   │   ├── receipt.handler.js
│   │   │   ├── typing.handler.js
│   │   │   └── presence.handler.js
│   │   └── validators.js             # Zod payload schemas for every socket event
│   ├── grpc/
│   │   ├── messaging.server.js       # Internal TLS server (DeleteGroupConversations, RemoveParticipant, PurgeUserMessagingData)
│   │   ├── grpc.auth.js              # Directional key validation + allowlists
│   │   ├── auth.client.js            # Calls AuthService (CheckUserStatus, GetUserDetails)
│   │   └── group.client.js           # Calls GroupService (CheckMembership, CheckGroupExists)
│   ├── proto/
│   │   ├── auth.proto
│   │   ├── group.proto
│   │   └── messaging.proto
│   └── utils/
│       ├── errors.js
│       └── grpcUtils.js
└── tests/
    ├── messaging-transactions.test.mjs
    ├── rest-auth-and-security.test.mjs
    ├── socket-integration.test.mjs
    └── grpc-integration.test.mjs
```

---

## 4. Database Strategy: Shared Supabase vs Dedicated Messaging Database

### Recommendation: **Dedicated Messaging PostgreSQL Database (or Isolated `messaging_service` Schema on a Dedicated Instance in Production)**

CircleUp services already separate domains via PostgreSQL schemas (`public` for Auth, `group_service` for Group, `location_service` for Location). For development and initial staging, isolating tables in a **`messaging_service` schema** (matching `group_service` and `location_service`) minimizes infrastructure setup; for production, **moving `messaging_service` onto its own dedicated PostgreSQL database** is recommended.

| Dimension | Shared Supabase Project (`messaging_service` schema) | Dedicated Messaging PostgreSQL Database |
|---|---|---|
| **Write throughput & bloat** | Chat messages + receipts (`UPDATE`/`INSERT` churn) compete with Auth login & Group transactional queries for CPU, IOPS, and autovacuum workers. | Isolated WAL, connection pool (`pg`), and autovacuum tuning tuned specifically for high-frequency inserts/receipt updates. |
| **Connection limits** | Supabase REST/PostgREST pools and Auth/Group/Location share connection slots. | Direct `pg.Pool` prepared statements and transactional locks (`SELECT ... FOR UPDATE`) without exhausting Auth/Group connection limits. |
| **Latency & pagination** | Extra network hops or PostgREST overhead if routed through Supabase REST. | Low-latency direct SQL (`pg` Pool) for monotonic `seq` allocation and keyset pagination (`WHERE conversation_id = $1 AND seq < $2`). |
| **Foreign keys to `auth.users`/`groups`** | Allows DB FKs *only* if Auth/Group live on the exact same Supabase DB (which is not guaranteed across CircleUp teammates' separate Supabase projects!). | Microservice data ownership enforced cleanly via UUIDs + Auth/Group gRPC validation + outbox/cleanup RPCs—matching existing `media-service` and `location-service` isolation. |
| **Tradeoff** | Simpler initial setup (`$0` extra DB). Fine for dev/test environments. | Requires separate backups, connection string (`DATABASE_URL`), and cross-service cleanup RPCs (which CircleUp already solves cleanly via outbox + gRPC!). |

---

## 5. PostgreSQL Database Design (`messaging_service` Schema)

### Entity Relationship Diagram

```mermaid
erDiagram
    CONVERSATIONS ||--o{ CONVERSATION_PARTICIPANTS : has
    CONVERSATIONS ||--o{ MESSAGES : contains
    CONVERSATIONS ||--o{ USER_CONVERSATION_STATE : tracks
    MESSAGES ||--o{ MESSAGE_RECEIPTS : generates
    MESSAGES ||--o| MESSAGES : replies_to

    CONVERSATIONS {
        uuid id PK
        varchar type "direct | group"
        varchar direct_pair_key UK "min(u1,u2):max(u1,u2)"
        uuid group_id UK "Group Service ID"
        varchar title
        text avatar_url
        uuid created_by
        uuid last_message_id
        bigint last_message_seq
        text last_message_preview
        timestamptz last_message_at
        timestamptz created_at
        timestamptz updated_at
    }

    CONVERSATION_PARTICIPANTS {
        uuid id PK
        uuid conversation_id FK
        uuid user_id
        varchar role "member | owner"
        timestamptz joined_at
        timestamptz left_at
        boolean is_active
        timestamptz muted_until
    }

    MESSAGES {
        uuid id PK
        uuid conversation_id FK
        bigint seq "monotonic per conversation"
        uuid sender_id
        uuid client_msg_id "idempotency key"
        varchar type "text | media | location | system"
        text body
        uuid media_id
        jsonb media_metadata
        jsonb location_payload
        uuid reply_to_message_id FK
        timestamptz edited_at
        timestamptz deleted_at
        uuid deleted_by
        timestamptz created_at
    }

    MESSAGE_RECEIPTS {
        uuid id PK
        uuid message_id FK
        uuid conversation_id
        uuid user_id
        timestamptz delivered_at
        timestamptz read_at
        timestamptz updated_at
    }

    USER_CONVERSATION_STATE {
        uuid id PK
        uuid conversation_id FK
        uuid user_id
        bigint last_delivered_seq
        bigint last_read_seq
        integer unread_count
        timestamptz pinned_at
        timestamptz archived_at
        bigint cleared_before_seq
        timestamptz updated_at
    }
```

### Core SQL Schema & Constraints

```sql
CREATE SCHEMA IF NOT EXISTS messaging_service;

-- 1. Conversations
CREATE TABLE messaging_service.conversations (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    type VARCHAR(16) NOT NULL CHECK (type IN ('direct', 'group')),
    direct_pair_key VARCHAR(80) UNIQUE,
    group_id UUID UNIQUE,
    title VARCHAR(120),
    avatar_url TEXT,
    created_by UUID NOT NULL,
    last_message_id UUID,
    last_message_seq BIGINT NOT NULL DEFAULT 0 CHECK (last_message_seq >= 0),
    last_message_preview VARCHAR(160),
    last_message_at TIMESTAMPTZ,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    CHECK (
        (type = 'direct' AND direct_pair_key IS NOT NULL AND group_id IS NULL) OR
        (type = 'group'  AND group_id IS NOT NULL AND direct_pair_key IS NULL)
    )
);

-- 2. Conversation Participants
CREATE TABLE messaging_service.conversation_participants (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    conversation_id UUID NOT NULL REFERENCES messaging_service.conversations(id) ON DELETE CASCADE,
    user_id UUID NOT NULL,
    role VARCHAR(16) NOT NULL DEFAULT 'member' CHECK (role IN ('member', 'owner')),
    is_active BOOLEAN NOT NULL DEFAULT TRUE,
    joined_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    left_at TIMESTAMPTZ,
    muted_until TIMESTAMPTZ,
    UNIQUE (conversation_id, user_id)
);

CREATE INDEX idx_cp_user_active
    ON messaging_service.conversation_participants (user_id, conversation_id)
    WHERE is_active = TRUE;

-- 3. Messages
CREATE TABLE messaging_service.messages (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    conversation_id UUID NOT NULL REFERENCES messaging_service.conversations(id) ON DELETE CASCADE,
    seq BIGINT NOT NULL CHECK (seq > 0),
    sender_id UUID NOT NULL,
    client_msg_id UUID NOT NULL,
    type VARCHAR(16) NOT NULL DEFAULT 'text' CHECK (type IN ('text', 'media', 'location', 'system')),
    body TEXT CHECK (body IS NULL OR char_length(body) <= 4000),
    media_id UUID,
    media_metadata JSONB,
    location_payload JSONB,
    reply_to_message_id UUID REFERENCES messaging_service.messages(id) ON DELETE SET NULL,
    edited_at TIMESTAMPTZ,
    deleted_at TIMESTAMPTZ,
    deleted_by UUID,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    UNIQUE (conversation_id, seq),
    UNIQUE (conversation_id, sender_id, client_msg_id)
);

-- Fast reverse-chronological & missed-message keyset pagination
CREATE INDEX idx_messages_conv_seq_desc
    ON messaging_service.messages (conversation_id, seq DESC);

-- 4. Message Receipts (per-recipient delivered & read timestamps)
CREATE TABLE messaging_service.message_receipts (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    message_id UUID NOT NULL REFERENCES messaging_service.messages(id) ON DELETE CASCADE,
    conversation_id UUID NOT NULL REFERENCES messaging_service.conversations(id) ON DELETE CASCADE,
    user_id UUID NOT NULL,
    delivered_at TIMESTAMPTZ,
    read_at TIMESTAMPTZ,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    UNIQUE (message_id, user_id)
);

CREATE INDEX idx_receipts_conv_user
    ON messaging_service.message_receipts (conversation_id, user_id, read_at);

-- 5. User Conversation State (O(1) sidebar counters, pin/archive, mute, watermark tracking)
CREATE TABLE messaging_service.user_conversation_state (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    conversation_id UUID NOT NULL REFERENCES messaging_service.conversations(id) ON DELETE CASCADE,
    user_id UUID NOT NULL,
    last_delivered_seq BIGINT NOT NULL DEFAULT 0,
    last_read_seq BIGINT NOT NULL DEFAULT 0,
    unread_count INTEGER NOT NULL DEFAULT 0 CHECK (unread_count >= 0),
    pinned_at TIMESTAMPTZ,
    archived_at TIMESTAMPTZ,
    cleared_before_seq BIGINT NOT NULL DEFAULT 0,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    UNIQUE (conversation_id, user_id)
);

CREATE INDEX idx_ucs_user_sidebar
    ON messaging_service.user_conversation_state (user_id, archived_at, pinned_at DESC, updated_at DESC);
```

### Schema Security & RLS
- `REVOKE ALL ON SCHEMA messaging_service FROM PUBLIC, anon, authenticated;`
- `ALTER TABLE ... ENABLE ROW LEVEL SECURITY;` with zero policies for `anon`/`authenticated` so all reads and writes pass strictly through `messaging-service`'s authenticated REST/Socket.IO application tier (`service_role` / dedicated DB role).
- **Soft deletion**: Setting `deleted_at = NOW(), deleted_by = p_actor_id, body = NULL, media_metadata = NULL, location_payload = NULL` removes deleted message contents while preserving `seq` continuity so client sync cursors never observe sequence holes.

---

## 6. REST API Specifications (`/api/messaging`)

All endpoints require `Authorization: Bearer <Supabase JWT>` verified by `auth.middleware.js` + `AuthService.CheckUserStatus`. `sender_id` / `user_id` is **always** sourced from `req.user.id`.

| Method | Endpoint | Purpose | Request Body / Query | Key Response (`2xx`) |
|---|---|---|---|---|
| `GET` | `/health` | Liveness check | None (public) | `200 { success: true, service: "messaging-service" }` |
| `POST` | `/api/messaging/conversations/direct` | Create or fetch canonical 1:1 DM | `{ recipientUserId: UUID }` | `200` (existing) or `201` (new) `{ success: true, data: Conversation }` (`403` if recipient missing/suspended) |
| `POST` | `/api/messaging/conversations/group/:groupId` | Ensure/sync conversation row for existing Group | None | `200/201` `{ success: true, data: Conversation }` (requires `GroupService.CheckMembership`) |
| `GET` | `/api/messaging/conversations` | List user's conversations sorted by pin + last activity | `?filter=all\|unread\|archived&cursor=<iso>&limit=30` | `200 { success: true, data: ConversationWithState[], nextCursor }` |
| `PATCH` | `/api/messaging/conversations/:id/state` | Pin, unpin, archive, unarchive, mute conversation | `{ pinned?: boolean, archived?: boolean, mutedUntil?: ISO \| null }` | `200 { success: true, data: UserConversationState }` |
| `GET` | `/api/messaging/conversations/:id/messages` | Paginated message history (keyset pagination) | `?beforeSeq=<int>&afterSeq=<int>&limit=50` (max `100`) | `200 { success: true, data: Message[], hasMore: boolean }` |
| `POST` | `/api/messaging/conversations/:id/messages` | REST send fallback / HTTP attachment commit | `{ clientMsgId: UUID, type, body?, mediaId?, locationPayload?, replyToMessageId? }` | `201 { success: true, data: Message }` (also emits `message:new` via Socket.IO!) |
| `PATCH` | `/api/messaging/messages/:messageId` | Edit message body (sender only, within 15 min window, `type='text'`) | `{ body: string }` (`1..4000` chars) | `200 { success: true, data: Message }` + emits `message:updated` |
| `DELETE` | `/api/messaging/messages/:messageId` | Soft-delete message (sender OR group `OWNER` via `CheckMembership`) | None | `200 { success: true, data: { id, conversationId, seq, deletedAt } }` + emits `message:deleted` |
| `POST` | `/api/messaging/conversations/:id/read` | Mark all messages up to `upToSeq` as read | `{ upToSeq: number }` | `200 { success: true, data: { lastReadSeq, unreadCount: 0 } }` + emits `message:read` |

---

## 7. Socket.IO Event Design

Namespace: `/` (path `/socket.io`) over TLS (`wss://` via gateway / `ws://` local dev). Clients join per-user room `user:<userId>` automatically upon authentication and explicitly join authorized conversation rooms `conv:<conversationId>`.

| Event | Direction | Payload | AuthZ & Rules | Acknowledgement (`callback(res)`) |
|---|---|---|---|---|
| `connection` | Lifecycle | Server connects after handshake middleware succeeds | Handshake checks `socket.handshake.auth.token` (or `Authorization: Bearer`) + `CheckUserStatus`; rejects with `Error("UNAUTHORIZED")` before entering connection handler. | N/A |
| `authentication` | Server → Client & Client → Server (re-auth on token refresh) | C→S `{ token: string }`; S→C `{ userId, serverTime, activePresence }` | Re-verifies rotated JWT before expiry (`jwtRefresh`) so long-lived sockets stay valid without disconnect. | `{ ok: true, data: { expiresAt } }` |
| `conversation:join` | Client → Server | `{ conversationId: UUID }` | Validates active `conversation_participants` row; for `group` type, re-verifies `GroupService.CheckMembership(group_id, userId, token)` failing closed if removed from group. Joins `conv:<conversationId>`. | `{ ok: true, data: { conversationId, lastMessageSeq } }` |
| `message:send` | Client → Server | `{ conversationId: UUID, clientMsgId: UUID, type, body?, mediaId?, locationPayload?, replyToMessageId? }` | Validates membership + payload schema + rate limit (`30 msg/10s`). Persists inside DB transaction (`seq` assigned, deduped on `client_msg_id`) **before** broadcasting. | `{ ok: true, data: { message } }` (identical persisted row returned on duplicate retry) |
| `message:new` | Server → Client | `{ message: Message }` | Broadcast to `conv:<conversationId>` **and** `user:<participantId>` (excluding cleared/removed participants) so sidebar unread badges update even if user hasn't opened that chat room yet. | Server-emitted |
| `message:delivered` | Client → Server / Server → Client | C→S `{ conversationId: UUID, upToSeq: number }`<br>S→C `{ conversationId, userId, upToSeq, deliveredAt }` | Verified participant; updates `message_receipts.delivered_at` + `user_conversation_state.last_delivered_seq = GREATEST(...)`; notifies sender sockets. | `{ ok: true }` |
| `message:read` | Client → Server / Server → Client | C→S `{ conversationId: UUID, upToSeq: number }`<br>S→C `{ conversationId, userId, upToSeq, readAt }` | Verified participant; atomically sets `unread_count = 0` for `<= upToSeq`, updates `message_receipts.read_at`, and notifies conversation room. | `{ ok: true, data: { unreadCount } }` |
| `typing:start` | Client → Server / Server → Client | `{ conversationId: UUID }` | Only emitted if socket has joined verified room `conv:<conversationId>`; throttled (1 emit / 2s per user+conv), auto-expires on server after 5s, never stored in DB. | Ephemeral (no DB write) |
| `typing:stop` | Client → Server / Server → Client | `{ conversationId: UUID }` | Same room guard; clears server typing timer and notifies `conv:<conversationId>` excluding sender. | Ephemeral |
| `presence:online` | Server → Client | `{ userId: UUID, status: "online", lastSeenAt }` | Set when user's active socket count transitions `0 → 1` (supports multiple browser tabs); broadcast only to users sharing an active conversation with `userId`. | Server-emitted |
| `presence:offline` | Server → Client | `{ userId: UUID, status: "offline", lastSeenAt }` | Triggered on `disconnect` only after grace timer (5s) confirms active socket count reaches `0` (avoids flicker on page refresh). | Server-emitted |
| `conversation:sync` | Client → Server | `{ cursors: [{ conversationId: UUID, lastSeenSeq: number }] }` | Authorized per conversation; replays missed messages (`seq > lastSeenSeq`, capped per batch with `hasMore`) + current `last_read_seq` watermarks on reconnect. | `{ ok: true, data: { synced: [...] } }` |

---

## 8. Security Architecture

1. **Socket & REST Authentication**:
   - Handshake middleware (`io.use(...)`) and REST `authenticateUser` parse `Bearer` tokens, verify signatures with `supabaseAuth.auth.getUser(token)`, and invoke `AuthService.CheckUserStatus(userId)` over TLS gRPC (`50051`). Suspended or deleted accounts fail closed (`403` / socket disconnect).
   - Never accept `senderId`, `userId`, or `role` from request body or socket event payloads; always derive identity from `req.user.id` / `socket.data.user.id`.
2. **Authorization & Room Isolation**:
   - Clients can **only** join `conv:<conversationId>` after verified participant & active Group membership check (`GroupService.CheckMembership`).
   - Cross-service cleanup (`GroupService` & `AuthService` -> `MessagingService` gRPC `:50055`): when a member is removed (`StopMemberMessages`), a group is deleted (`DeleteGroupConversations`), or a user deletes/suspends their account (`PurgeUserMessagingData`), Messaging marks `conversation_participants.is_active = false`, evicts the user's sockets from `conv:<conversationId>` via `io.in("user:<userId>").socketsLeave(...)`, and deletes/anonymizes messages per retention policy.
3. **Input Validation, Rate Limiting & Privacy**:
   - Strict Zod validation on all REST/socket payloads (UUIDs, max body 4,000 chars, valid `type`, non-spoofable `mediaId`).
   - Sliding-window rate limiters: REST auth/write throttling + Socket.IO per-socket/per-user event limiter (`30 messages / 10s`, `1 typing / 2s`, max socket `maxHttpBufferSize: 16KB`).
   - Structured JSON logs include `requestId`, `conversationId`, `messageId`, `seq`, `statusCode` — **never** JWTs, service keys, message bodies, or raw attachment URLs.
   - Browsers talk only to `:5005` REST/Socket.IO; internal gRPC ports (`50051`–`50055`) stay strictly on `circleup-network`.
4. **Directional Internal gRPC Credentials** *(future coordination with Auth & Group)*:
   - `MESSAGING_TO_AUTH_GRPC_KEY` (`messaging-service` → `auth-user-service:50051`: `CheckUserStatus`, `GetUserDetails`)
   - `MESSAGING_TO_GROUP_GRPC_KEY` (`messaging-service` → `group-service:50052`: `CheckGroupExists`, `CheckMembership`)
   - `GROUP_TO_MESSAGING_GRPC_KEY` (`group-service` → `messaging-service:50055`: group/member cleanup RPCs)
   - `AUTH_TO_MESSAGING_GRPC_KEY` (`auth-user-service` → `messaging-service:50055`: user deletion/suspension cleanup)

---

## 9. Reliability & Consistency Design

1. **Atomic Transaction & Lock-Safe Ordering (`send_message_tx`)**:
   - Inside a single `BEGIN ... COMMIT` PostgreSQL transaction:
     1. Check for existing `(conversation_id, sender_id, client_msg_id)` first (fast idempotent replay without incrementing `seq` on duplicate retries!).
     2. `SELECT last_message_seq FROM messaging_service.conversations WHERE id = $1 FOR UPDATE;` (prevents `seq` races under concurrent senders).
     3. Increment `seq = last_message_seq + 1`, `INSERT` into `messages`, `UPDATE conversations` (`last_message_id`, `last_message_seq`, `last_message_preview`, `last_message_at`), and `UPDATE user_conversation_state` incrementing `unread_count = unread_count + 1` for other active participants.
2. **Persist-Before-Broadcast**:
   - Socket.IO `message:new` and REST/Socket acks execute **only after `COMMIT` returns**. If DB commit fails, no client sees phantom messages; the sender retries safely with the exact same `clientMsgId`.
3. **Multi-Device & Reconnection Sync**:
   - Every user maintains sockets in room `user:<userId>`. A message sent on Device A triggers `message:new` to Device B in `user:<userId>`, and reading on Device A emits `message:read` so Device B clears its unread badge in lockstep.
   - On reconnect, the client emits `conversation:sync` with its highest local `seq` per conversation; the server returns gaps in strict `seq ASC` order (`seq > lastSeenSeq`).
4. **Graceful Shutdown**:
   - `SIGINT` / `SIGTERM` stops accepting new HTTP/WS connections (`io.close()`), flushes active PostgreSQL queries, calls `pool.end()`, shuts down gRPC server (`tryShutdown` with timeout fallback) & closes outgoing gRPC channels before process exit.

---

## 10. Docker Integration Plan (For Implementation Phase)

When approved, `docker-compose.yml` adds:
- Service `messaging-service` on `circleup-network` publishing `5005:5005` (REST + Socket.IO) and exposing `50055/tcp` internally (TLS gRPC).
- Hardening parity with Auth/Media/Location: `user: "1000:1000"`, `read_only: true`, `security_opt: [no-new-privileges:true]`, `cap_drop: [ALL]`, mounted certs `./services/messaging-service/certs:/app/certs:ro` (`messaging.crt` SAN `DNS:messaging-service`), and `HEALTHCHECK` against `http://127.0.0.1:5005/health`.
- Optional `redis` service behind `profiles: ["scale"]` when running multiple `messaging-service` replicas.

---

## 11. Implementation Milestones & Testing Strategy

| Milestone | Scope | Verification Criteria |
|---|---|---|
| **M1 — Migrations & Core Repo** | `001_create_messaging_tables.sql`, `002_messaging_transactions.sql`, DB pool & transactional repositories | Concurrent PostgreSQL `send_message_tx` race test proves strictly gapless `seq`, duplicate `client_msg_id` idempotency, and accurate `unread_count` |
| **M2 — Auth, REST API & gRPC Clients** | JWT + `AuthService`/`GroupService` clients, REST conversations/history/read/edit/delete, Helmet/CORS/rate-limits | Supertest/fetch tests for `401`/`403` isolation, keyset pagination, and sanitized error handling |
| **M3 — Socket.IO Real-Time Engine** | Handshake JWT auth, room join guard, `message:send`, `delivered`/`read`, `typing`, `presence`, `conversation:sync` | Automated Socket.IO integration tests: unauthorized room rejection, persist-before-broadcast, reconnect gap sync, multi-tab presence |
| **M4 — Internal gRPC Cleanup Hooks** | `messaging.server.js` (:50055) + coordinated Auth/Group allowlist updates | Ephemeral TLS cert tests verifying directional keys, RPC allowlists, and immediate socket eviction |
| **M5 — Docker & Frontend Integration** | `messaging-service` Dockerfile/Compose + swap `frontend/member-app/src/features/chats/chatTransport.js` from local preview to live `:5005` REST + Socket.IO client | Live Docker stack checks (`npm run test:integration` extension) + Vite build + Chrome browser E2E verification |

---

## 12. Phase 8 Distributed Messaging Redis Implementation (Opt-In)

Implemented behind `MESSAGING_REDIS_ENABLED=true` (default `false` preserves single-instance in-memory mode identically). Deployed via separate [compose.messaging-redis.yaml](../../compose.messaging-redis.yaml) (`redis@sha256:7f7d30b7fdd09467bac58198a1f166dd69789d348d4fe859cccb20e0cf287fbe`, internal `circleup-network` only, zero published ports, `--maxmemory 192mb --maxmemory-policy noeviction` — upgraded from `volatile-ttl` in Phase 9 so short-TTL rate-limit keys cannot be evicted and silently reset under memory pressure — private `MESSAGING_REDIS_PASSWORD` from gitignored `.env.messaging-redis`). Never share LiveKit's revocation Redis.

### Client Separation & Transports
- `pubClient` / `subClient`: Dedicated Socket.IO `@socket.io/redis-adapter@8.3.0` Pub/Sub connections (`key: <prefix>socket.io`).
- `cmdClient`: Separate command connection for presence, typing, rate limiting, and `/ready` `PING`.
- **Sticky sessions**: Prefer `transports: ["websocket"]`. When HTTP long-polling is enabled behind a proxy/load balancer across ≥ 2 replicas, enforce `sid`/cookie sticky sessions so polling requests hit the owning replica.

### Redis Key Structure & Expiration (default prefix `cu:msg:`)
| Key pattern | Type | Expiry | Purpose |
|---|---|---|---|
| `cu:msg:socket.io*` | Pub/Sub | Ephemeral | Socket.IO room & user-room fan-out across replicas |
| `cu:msg:presence:user:<userId>` | Hash | Per-field `<expiresAtMs>:<instanceId>` + safety hash `EX` | Multi-device/multi-instance presence; expired fields pruned atomically on connect, heartbeat, disconnect, and read |
| `cu:msg:presence:last_seen:<userId>` | String | `EX 86400` | Privacy-gated last-seen timestamp |
| `cu:msg:presence:grace:<userId>` | String | `PX <offlineGraceMs>` | Cross-instance disconnect grace cancellation token |
| `cu:msg:typing:<convId>:<userId>` | String | `PX <expireMs>` (5000ms) | Ephemeral typing flag (never persisted to PostgreSQL) |
| `cu:msg:typing_throttle:<convId>:<userId>` | String | `PX <minEmitIntervalMs>` (1000ms) | Atomic `SET NX PX` typing event throttle |
| `cu:msg:rl:ws:<bucket>:<subject>` | String | `PEXPIRE <windowMs>` | Atomic Lua socket limits (`ws:connect`, `conversation:join`, `message:send`, `receipt`, `typing`, `conversation:sync`, `auth:refresh`) |
| `cu:msg:rl:http:<name>:<subject>` | String | `PEXPIRE <windowMs>` | Atomic Lua REST limits (`global`, `read`, `write`) |

### Failure & Outage Behavior
- **Authentication / authorization:** Always fail-closed (`CheckUserStatus`, `GroupService.CheckMembership`, PostgreSQL `messaging_app` RLS).
- **Security-critical rate limits** (`ws:connect`, `auth:refresh`, `message:send`, `conversation:join`, `receipt`, `conversation:sync`, HTTP `global`/`read`/`write`): Bounded by `withRedisTimeout` and fail **closed** with `503 RATE_LIMIT_UNAVAILABLE` on Redis outage, timeout, or `OOM` (never silently bypass limits).
- **Presence & typing** (`typing` bucket): Degrade safely without crashing sockets or blocking PostgreSQL persistence.
- **`GET /ready`:** Reports `database` (`UP`/`DOWN`) and `redis` (`DISABLED`/`UP`/`DOWN`); returns `503 NOT_READY` whenever Redis is enabled and down. `GET /health` remains fast liveness (`200`).
- **PostgreSQL** remains the sole authoritative store for messages, sequences, receipts, and idempotency. In Phase 9, `messaging.service.js`/`conversation.repository.js` switched group conversation sync to migration `003`'s `SECURITY DEFINER` `sync_verified_group_conversation` RPC (fixing `42501` under `messaging_app` RLS for second members; falls back strictly on `42883` for legacy `001+002`-only test DBs).

### Auth & Messaging Revocation Note (Phase 9 Local Readiness)
- Auth `003_proposed_account_lifecycle_outbox.sql` + `server.js` `AUTH_LIFECYCLE_OUTBOX_ENABLED` hook remain disabled/unapplied pending DB-owner approval.
- Phase 9 implemented local-only durable Auth-to-Messaging revocation: canonical `proto/messaging.proto` (+ copies), proposed unapplied `services/messaging-service/migrations/004_proposed_account_lifecycle.sql` (`PENDING` → `COMPLETED` ledger, monotonic `account_version`, stale `ACTIVE` protection), `src/services/accountRevocation.js` (authoritative DB + Redis revocation marker, fail-closed on Redis outage, clears stale local cache on cross-replica reactivation), `src/grpc/messaging.server.js` (one-way TLS, distinct `AUTH_TO_MESSAGING_GRPC_KEY`, allowlist), and optional hooks in `socket.server.js` (`io.in(room).disconnectSockets(true)` on revoke) and `auth.middleware.js`. Live `server.js` wiring, Auth-side `messaging.client.js`, `AUTH_TO_MESSAGING_GRPC_KEY`, Messaging TLS cert, and `004` DB application await explicit approval. Asynchronous pre-notification blind window remains documented (not zero-delay).
- Combined real PG18 (`messaging_app` + RLS + `001..004`) + Redis 7 (`noeviction`) two-instance E2E suite passed `28/28`.

### Rollback Procedure
Set `MESSAGING_REDIS_ENABLED=false` and recreate `messaging-service` (automatically reverts to single-instance in-memory mode with zero DB changes). Stop/remove `compose.messaging-redis.yaml` only if decommissioning distributed mode; LiveKit Redis and PostgreSQL are unaffected.
