# Group calling HTTP contract

Calling is opt-in. When disabled these routes are absent. Use HTTPS outside local development. The base below is `/api/groups/:groupId/calls`. Both IDs must be UUIDs. Use one Supabase bearer token. Group verifies it through existing authentication, then requires Auth to report an existing active account and a current OWNER or MEMBER row. The server derives identity and room, ignoring client identity, role and room fields.

Successful Group responses have `{success:true,data:...}` with Cache-Control no-store. A session contains id, group_id, call_type, status, started_at and ended_at. Timestamps are nullable ISO strings. Status is creating, active, ending or ended. Start, active, details and join session objects include can_end for the requesting user. End always checks the current role again. There is no list of past calls.

| Method and suffix | Body | Additional rule | Success data | Specific errors |
|---|---|---|---|---|
| POST base | JSON `{"type":"voice"}` or `{"type":"video"}` | OWNER or MEMBER, explicit flags | 201 session, join separately | 400 type, 403 role/flags, 409 open session |
| GET /active | none | member | 200 active session | 404 no active call |
| GET /:callId | none | member of owning group | 200 session | 404 absent or different group |
| POST /:callId/join | none | active session, matching room SID and current flags | 200 object with call, url, token, ttl_seconds | 403 flags, 404 absent, 409 inactive or missing room |
| POST /:callId/leave | none | active session, self only | 200 `{"left":true}` after revocation and removal if present | 404 absent, 409 inactive |
| POST /:callId/end | none | current OWNER, even if flags disabled | 200 ended session, including repeat end | 403 role, 404 absent, 409 competing transition |
| POST /api/webhooks/livekit (absolute) | exact signed application/webhook+json or application/json bytes | LiveKit Authorization signature and body digest, no user JWT | 204 including unknown rooms and ignored events | 401 failed verification, 413 oversize, 415 unsupported body, 503 retry |

Group errors use `{success:false,message}`. All Group operations can return 400 for malformed input, 401 for absent or invalid JWT, 403 for inactive account or missing membership, 413 for body above 4 KiB, 415 for non-JSON or compressed bodies, 503 for unavailable Auth, database or LiveKit. Existing authentication middleware can return 500 on unexpected failures. Never forward internal error details. Do not retry start blindly after an ambiguous response. Read active first. An ending session can block creation until cleanup succeeds.

## Client sequence

1. Read active, or start as OWNER or MEMBER. Ask for join immediately before connecting. Keep the returned token in memory. Do not persist, log or send it to analytics.
2. Use the official Room client with url and token. A connected socket may still be waiting for media authorization. Subscribe to permission changes and also check current local participant permissions after connect. Wait for both canPublish and canSubscribe before starting the microphone or subscribing. Request camera only in video. The demo disconnects after ten seconds without permission. Request a fresh join after failure. Handle device denial with local disconnect and a new join after permission is restored.
3. Rely on SDK automatic reconnect for transient interruption. After final disconnect request a fresh join. One identity per user per room means a second connection can replace the first. Duplicate join requests refresh authorization without adding a participant row.
4. On leave, disconnect and release tracks even if HTTP fails. On owner end, expect a server disconnect. Poll active after ambiguous failures. The UI must never implement authorization on its own.

The standalone lab in `services/group-service/demo` uses the local API and the installed browser SDK. Run `node demo/serve.mjs` from Group and open http://127.0.0.1:5174. Use that exact FRONTEND_ORIGIN on a disposable Group instance. Enter an isolated Group UUID and a disposable test JWT. The lab requires a functioning Group data store and status provider. The automated native smoke instead injects synthetic state and does not require either. The repository member and admin frontends have separate ownership.

### Approved access matrix

| Action | OWNER | MEMBER | Missing membership or inactive account |
|---|---|---|---|
| Start, join or reconnect voice | VOICE_CALLS | VOICE_CALLS | Deny |
| Start, join or reconnect video | Both flags | Both flags | Deny |
| Inspect or leave self | Yes | Yes | Deny |
| End for everyone | Yes | No, even as creator | Deny |

Both flags means VOICE_CALLS and VIDEO_CALLS set explicitly true. Missing flags deny. A failed status dependency returns 503. Do not turn a dependency outage into a suspension message.

For frontend integration, render End only when the current session's can_end is true. Re-fetch after role changes. On 409 refresh active state. On 403 show the server's safe reason. On 503 back off and allow retry. Stop local devices on final disconnect and request a new join for a new session. SDK-managed reconnection can reuse credentials before server reconciliation. Never construct signaling URLs with tokens yourself.

A signed webhook can return 503 after partial participant cleanup. Retry delivery with a valid signature. The handler reads current state again, so a retry does not grant admission.
