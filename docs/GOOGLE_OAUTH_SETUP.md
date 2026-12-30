# CircleUp — Real Google OAuth 2.0 Setup Guide (Supabase Auth + PKCE)

Last updated: 2026-12-30 (Phase 10.3 — Final Closure)
Supabase project host: `mrvfopnureooienbeumr.supabase.co`
Current Supabase provider status: **`external.google = true`** (`external_providers_true: ["google", "email"]`, `disable_signup: false`, `mailer_autoconfirm: true`)
Deployed Auth container: `circleup-auth-service:phase102-oauth-hardening` (`dac158fb23f3`, rollback `circleup-rollback/auth-user-service:phase10-oauth-78ca22da9234`); migration `004` remains **unapplied**

---

## Architecture Overview

CircleUp reuses **Supabase Auth's native Google OAuth 2.0 + PKCE flow** — no second authentication system, no backend-stored Google Client Secret, and zero secrets in Git or frontend builds:

1. Member App (`ContinueWithGoogleButton.jsx`) queries `GET /api/auth/oauth/config?redirect_to=<origin>/auth/callback` (public config only; zero secrets).
2. Clicking **Continue with Google** starts `@supabase/supabase-js` `signInWithOAuth({ provider: "google", options: { redirectTo, queryParams: { prompt: "select_account" }, skipBrowserRedirect: true } })` using `flowType: "pkce"` and dedicated `storageKey: "circleup_oauth_pkce_v1"`.
3. Browser verifies the returned authorize URL origin matches `supabaseUrl` before redirecting.
4. Google authenticates the user and returns to `https://mrvfopnureooienbeumr.supabase.co/auth/v1/callback`, which redirects to `<origin>/auth/callback?code=...`.
5. `AuthCallbackPage.jsx` scrubs `?code=` immediately via `window.history.replaceState`, exchanges the single-use code via `exchangeCodeForSession(code)` (once, guarded against React 19 `StrictMode`), rejects implicit `#access_token=` fragments, and clears temporary PKCE storage.
6. Frontend calls `POST /api/auth/oauth/complete` with `Authorization: Bearer <access_token>` (request body ignored).
7. Auth User Service (`oauth.service.js`) verifies the JWT via `supabase.auth.getUser(token)`, requires a verified Google identity and confirmed email, checks `profiles` by `user.id`, blocks cross-account email conflicts (`409 IDENTITY_CONFLICT`), enforces `suspended`/`deleted` (`403` + local sign-out), hardcodes `role = 'user'` for first-time profiles, backfills blank `full_name`/`avatar_url` (`https://` only), and never overwrites existing custom fields or `role`.
8. Session is saved into existing `circleup_member_session_v1` — identical JWT contracts across Auth, Group, Messaging (+ Socket.IO), Media, Location, and LiveKit calling.

---

## Manual Dashboard Setup (Account Owner Only)

> **Security:** Never paste the Google OAuth Client Secret into chat, Git, `.env.example`, or frontend `.env` files. Enter it **only** inside the Supabase Auth Dashboard.

### Step 1 — Google Cloud Console
1. Open [Google Cloud Console](https://console.cloud.google.com/) and select or create the **CircleUp** project (e.g. `circleup-oauth-dev`).
2. Navigate to **APIs & Services → OAuth consent screen** (or **Google Auth Platform**):
   - User Type: **External** (or Internal if using a Google Workspace org).
   - App name: `CircleUp`, User support email & Developer contact email: project owner's email.
   - Scopes: keep minimal default non-sensitive scopes (`openid`, `.../auth/userinfo.email`, `.../auth/userinfo.profile`).
   - While in **Testing** publishing status, add **Test users** (every approved Google account allowed to test sign-in — including desktop and Android emulator test accounts).
3. Navigate to **APIs & Services → Credentials → Create Credentials → OAuth client ID**:
   - Application type: **Web application**
   - Name: `CircleUp Supabase Web Client`
   - **Authorized JavaScript origins**:
     - `http://localhost:5173`
     - `http://127.0.0.1:5173`
     - *(When deployed)* `https://<your-deployed-member-app-domain>`
   - **Authorized redirect URIs** *(exact Supabase Auth callback!)*:
     - `https://mrvfopnureooienbeumr.supabase.co/auth/v1/callback`
4. Click **Create**. Copy the **Client ID** and **Client Secret** directly into Step 2 (do **not** commit or share the secret).

### Step 2 — Supabase Auth Dashboard
1. Open your existing project (`mrvfopnureooienbeumr`) → **Authentication → Providers → Google**.
2. Toggle **Enable Sign in with Google** → **ON**.
3. Paste the **Client ID** and **Client Secret** from Step 1.
4. Keep **Skip nonce check** **OFF** (leave default secure verification enabled).
5. Click **Save**.
6. Navigate to **Authentication → URL Configuration**:
   - **Site URL**: `http://localhost:5173` *(update to deployed HTTPS origin in production)*
   - **Redirect URLs** (exact allowlist):
     - `http://localhost:5173/auth/callback`
     - `http://127.0.0.1:5173/auth/callback`
     - *(When deployed)* `https://<your-deployed-member-app-domain>/auth/callback`
   - **Save** changes.
7. Confirm automatic identity linking settings (**Authentication → Settings**): leave email confirmation enabled so unverified identities cannot link onto existing password accounts.

### Step 3 — Android Emulator Notes
- Because Android emulator Chrome reaches the Member App via `adb reverse tcp:5173 tcp:5173` (`http://localhost:5173`), it uses the **same** `http://localhost:5173/auth/callback` redirect URI — no extra redirect URI is needed for emulator browser testing.
- Ensure the emulator has internet DNS working (`svc wifi disable` if virtual `wlan0` lacks a default route) and a Google account/browser session is available to complete Google's consent screen interactively.

### Step 4 — Optional Migration `004` (Requires DB-Owner Approval)
- `services/auth-user-service/migrations/004_oauth_profile_provisioning.sql` upgrades `public.handle_new_user()` so `full_name` and `https://`-only `avatar_url` populate automatically inside the `auth.users` insert trigger (hardcoding `role = 'user'`, `status = 'active'`).
- **Even before `004` is applied**, `POST /api/auth/oauth/complete` safely backfills blank `full_name`/`avatar_url` on first sign-in.

---

## Environment Variables (Names Only — Zero Secrets)

- **`services/auth-user-service/.env`** (see `.env.example`):
  - `OAUTH_REDIRECT_URL=http://localhost:5173/auth/callback`
  - `OAUTH_ALLOWED_REDIRECT_URLS=http://localhost:5173/auth/callback,http://127.0.0.1:5173/auth/callback`
- **`frontend/member-app/.env`** *(optional; falls back to `/api/auth/oauth/config` public values)*:
  - `VITE_SUPABASE_URL=` *(public project URL only)*
  - `VITE_SUPABASE_PUBLISHABLE_KEY=` *(public anon/publishable key only — never `service_role` or Google Client Secret)*

---

## Phase 10.1 Live Evidence & Local Follow-Up Fixes (2026-12-30)

- **Real Desktop Chrome Google login verified (no migration `004`)**:
  - `POST /api/auth/oauth/complete` -> `200` (`804 ms`), `GET /api/auth/me` -> `200` (`631 ms`), `POST /api/auth/refresh` -> `200` (`385 ms`, `467 ms`), gRPC `CheckUserStatus` -> `grpcStatus: 0`.
  - Redacted Supabase audit: `22` Auth users / `22` profiles (`0` duplicate emails): `20` email-only, `1` Google-only (`...e768b0`, `identitiesCount: 1`, `role: user`, `status: active`, `hasFullName: true`, `hasAvatarInProfile: true`), `1` linked email+Google (`...fe932d`, `identitiesCount: 2`, existing account created `2026-12-29T17:02:35Z` auto-linked by Supabase on confirmed email at `2026-12-30T05:42:16Z`).
  - Email/password login negative check: `POST /api/auth/login` with nonexistent credentials -> `401 Invalid credentials`.
- **Avatar investigation (no browser security weakened)**:
  - Both Google `lh3.googleusercontent.com` `=s96-c` URLs return `200 OK`, valid `96x96` 8-bit RGB PNG, no `CSP`/`CORP`/`Retry-After`. Byte/color analysis (`1,721 B` / `114` unique RGB colors and `1,324 B` / `103` unique RGB colors, identical top corners) indicates Google's own default generated letter-initial PNG rather than a custom photo.
  - Added `decoding="async"` and `data-avatar-mode="image" | "fallback"` in `Avatar.jsx` (keeping `referrerPolicy="no-referrer"` intact) so browser image loads vs `onError` fallbacks are unambiguously observable.
- **Local follow-up fixes (NOT yet redeployed into `auth-user-service`)**:
  - `services/auth-user-service/src/server.js`: `dns.setDefaultResultOrder("ipv4first")` to avoid Docker Desktop `DNS6: ESERVFAIL` cold stalls.
  - `services/auth-user-service/src/services/oauth.service.js`: raised `/auth/v1/settings` timeout from `5s` to `10s`, stopped caching transient errors/non-OK responses for 60s (fail-closed per call, immediate recovery), and added `has_password` + `hasPasswordProvider`.
  - `services/auth-user-service/src/controllers/auth.controller.js`: `GET /api/auth/me` returns `auth_providers`/`has_password`; `POST /api/auth/change-password` returns `400 PASSWORD_LOGIN_NOT_ENABLED` for Google-only accounts.
  - `frontend/member-app/src/features/profile/components/ProfileView.jsx` + `supabaseOAuth.js` (`getAccountAuthInfo`): Google-only accounts see a **Password & Sign-In** card linking to Google Account security (`rel="noopener noreferrer"`); linked accounts retain the password form with a clear note.

---

## Authenticated Cross-Service Integration Test Matrix (Pending Approval)

| Service | Test Case | Mode | Approval Needed | Expected Result |
| --- | --- | --- | --- | --- |
| Auth (`5001`) | `GET /api/auth/me`, `POST /api/auth/refresh`, `POST /api/auth/logout`, repeat Google login | Read/session only | None (manual Chrome) | `200`, same profile ID, `0` duplicate profiles, `401` after logout/invalid JWT |
| Auth (`5001`) | Suspended Google account rejection (`403` + local sign-out) | Synthetic fixture mutation | Explicit DB/lifecycle approval | Blocked on `/oauth/complete` and `/me`; do **not** suspend personal account |
| Group (`3002`) | `GET /api/groups` with Google JWT (no groups yet) | Read-only | None | `200 []`; invalid JWT -> `401` |
| Group (`3002`) | Invite Google user as `MEMBER` to approved test group, inspect `/members`, `/storage` | Fixture write | Explicit Group-owner approval | `200` member list & storage; non-member access -> `403` |
| Messaging (`5005`) | `GET /api/messaging/conversations`, Socket.IO handshake with Google JWT | Read-only | None | `200` (empty until group join), WS auth succeeds; invalid JWT rejected |
| Messaging (`5005`) | Sync group conversation, send/receive message, receipt update | Fixture write | Explicit fixture-write approval | `200` persisted under RLS (`messaging_app`), cross-client delivery |
| Media (`5004`) | `GET /api/media/group/:id` as non-member (`403`), upload/signed preview as member | Read / Fixture write | Approval for upload | Non-member `403`; member upload + signed `<img>` preview `200` |
| Location (`5000`) | `GET /api/location/group/:id` non-member (`403`), pin/live start-patch-stop as member | Read / Fixture write | Approval for session/pin | Non-member `403`; member synthetic PATCH + stop -> `0` active rows |
| LiveKit (`17443`) | Join/start call on allowlisted group `b2bca04b-...`, member end-call `403`, owner end `200` | Fixture write + allowlist | Explicit calling approval | Audio/video connect, `403` member end, `0` active rooms afterward |

---

## Android Emulator Google OAuth Acceptance Guide (Prepared)

Current machine check: `adb.exe` = present, `emulator.exe` = present, AVD **`CircleUp_Test_Device`** = present (currently **stopped**; `adb devices` empty).

1. Ensure Vite IPv4 dev server is running (`127.0.0.1:5173`, currently `task-1953`).
2. Start emulator:
   ```powershell
   & "$env:LOCALAPPDATA\Android\Sdk\emulator\emulator.exe" -avd CircleUp_Test_Device -dns-server 8.8.8.8,1.1.1.1 -no-audio -no-boot-anim -gpu auto -no-snapshot-save
   ```
3. Disable unrouted virtual Wi-Fi so `eth0` DNS reaches Google/Supabase:
   ```powershell
   & "$env:LOCALAPPDATA\Android\Sdk\platform-tools\adb.exe" -s emulator-5554 shell svc wifi disable
   ```
4. Configure all 7 `adb reverse` mappings (`5173`, `5001`, `3002`, `5000`, `5004`, `5005`, `17443`).
5. Open `http://localhost:5173/login` in Android Chrome (uses the same allowlisted `http://localhost:5173/auth/callback` redirect URI).
6. Tap **Continue with Google** and complete Google sign-in **privately** inside the same Chrome tab (PKCE code verifier lives in `circleup_oauth_pkce_v1` `localStorage` for that origin/tab). Ensure the Google test account is listed under OAuth Consent Screen Test Users if app is in Testing mode.
7. Verify `/app` loads Google name/email/avatar (`data-avatar-mode`), `USER` role, Google-only Password card, page refresh persistence, logout, and repeat login with zero duplicate profiles.

---

## Phase 10.2 Hardened Deployment & Synthetic Cross-Service Acceptance (2026-12-30)

- **Auth `phase102-oauth-hardening` deployed (`dac158fb23f3`, `--no-deps`, `OTHER_9_IDENTICAL=True`, `restarts=0`, migration `004` unapplied)**:
  - Rollback tag: `circleup-rollback/auth-user-service:phase10-oauth-78ca22da9234` (`78ca22da9234`).
  - Image verified non-root `uid=1000(node)`, `IPV4FIRST_OK`, `PW_GUARD_OK`, `TIMEOUT_10S_OK`, zero secrets/certs inside `/app`.
  - **First cold** `GET /api/auth/oauth/config` -> `200`, `googleEnabled: true` in **`234 ms`** (down from `5,005 ms` timeout + 60s error cache); `127.0.0.1` -> `200` (`6 ms`); evil redirect -> `400 INVALID_REDIRECT_URL`; `/oauth/complete` no-auth/bad-JWT -> `401`; `/me` & `/change-password` no-auth -> `401`; bad email/pw login -> `401`; **zero** `outbox poll deferred` errors in startup logs.
- **Disposable Messaging tests (`0` skipped)**:
  - Ran against ephemeral `postgres:17-alpine` + `redis:7-alpine` (`DISP_CLEANED=true`): **`9/10` passed** (`account-revocation`, `redis-distributed` 2-instance, `rest-api-and-security` PG, `socket-realtime` handshake + presence). The single failure (`socket-realtime.test.mjs:566`) is a non-deterministic `Promise.all([sA1, sB, sA2])` ordering assumption: when `USER_B` wins `seq=4`, `002_messaging_transactions.up.sql:174-177` intentionally advances sender `USER_B`'s own `last_delivered_seq` to `4`.
- **Isolated synthetic cross-service suite (`Owner A` + `Member B`, temp group `1a4d10cf-7614-4e90-aec9-4ba99770ff95` deleted afterward)**:
  - Non-member rejection: Group `404`, Media `403`, Location `403`, Messaging `403`.
  - Group: unauth/bad-JWT `401`, create `201`, invite `201`, join `200`, members `2`, deleted `200`.
  - Direct Messaging reuse `200`; Group Messaging conv sync `201` (Member B RLS sync `200`), bad WS rejected, real-time `message:send` -> `message:new` (`seq: 1`), `delivered: true`, `read: true`, history `200`.
  - Media: unauth `401`, upload `201`, list `200`, download `200`, delete `200`.
  - Location (`/location/...`): unauth `401`, start `200`, `PATCH /location/update` `200`, member live `200`, pin create `201`, pin delete `200`, stop `200`, `activeAfterStop: 0`.
  - LiveKit (existing allowlisted `b2bca04b-...` **only**; allowlist unchanged): unauth `401`, non-allowlisted temp group rejected `403`, start `201`, Member B join `200`, Member B end rejected `403`, Owner A end `200`, active check `404`, `activeRooms: 0`.
  - Post-cleanup invariants: `leftoverTempGroups: 0`, `fixtureMembers: 2`, `callStatuses: {ended: 9}`, `location_cleanup_outbox`: `11` total / `0` open (`4` `StopMemberLocation:done`, `7` `DeleteGroupLocationData:done`), `activeLiveLocationsTotal: 5`, `activeLiveInTempGroup: 0`, `totalProfiles: 22`, `duplicateProfileEmails: 0`.
- **Android emulator (`CircleUp_Test_Device`)**: Booted (`task-2662`), `wlan0` disabled, all **7** `adb reverse` mappings active (`5173`, `5001`, `3002`, `5000`, `5004`, `5005`, `17443`), `http://localhost:5173/login` open in Android Chrome awaiting private manual sign-in.
- **Deferred (Approval 3)**: No destructive suspension/deletion test executed; Phase 9.4.1 live lifecycle evidence and Auth unit tests retained. Live Google-specific account suspension/deletion remains unverified.

---

## Phase 10.3 Final Google OAuth Closure (2026-12-30)

- **Live Google-session read-only audit (redacted; zero PII/tokens exposed)**:
  - `22` Auth users / `22` `public.profiles`, **`0` duplicate emails**: `20` email-only, `1` Google-only (`...e768b0`, `identitiesCount: 1`, `role: user`, `status: active`, `createdAt: 2026-12-30T05:43:53Z`, `lastSignInAt: 2026-12-30T05:43:54Z`), `1` linked email+Google (`...fe932d`, `identitiesCount: 2`, `role: user`, `status: active`, `createdAt: 2026-12-29T17:02:35Z`, `lastSignInAt: 2026-12-30T06:02:55Z`).
  - Auth logs (`phase102-oauth-hardening`): `POST /logout` `200` (`684 ms`), `GET /oauth/config` `200`/`304`, `POST /oauth/complete` `200` (`778 ms`, `06:02:57Z`), `GET /me` `200` (`689 ms`), `304` (`1,699 ms`), `200` (`783 ms`), **`0`** `outbox poll deferred` errors. Note: `...e768b0` completed `/oauth/complete` on prior `phase10-oauth` (`05:43:55Z`) and had `POST /refresh` `200` (`05:44:01Z`, `05:44:06Z`); `...fe932d` completed returning-user login on `phase102-oauth-hardening` (`06:02:57Z`, reusing its existing ID). No `POST /change-password` call was issued with a personal Google-only JWT (`400 PASSWORD_LOGIN_NOT_ENABLED` is verified in Auth unit tests).
  - Live cross-service read-only & session hits (`...fe932d`, Desktop & Android UI showing `USER` role, `"Google Linked"` badge, and linked Change Password note): Auth `POST /oauth/complete` `200` (`778 ms`), `GET /me` `200`/`304`/`200`, `POST /logout` `200` (`686 ms`, triggering WS `disconnect` `200`); Media `GET /group/.../storage` `200` (`2,561 ms`) + `GET /group/...` `200` (`3,297 ms`) via gRPC `CheckUserStatus` `0`; Messaging `CheckUserStatus` `0`, `GET /conversations` `200`/`304`, `GET /watermarks` `200`, `GET /messages` `304`, **3** Socket.IO `connection` events, `conversation:join` `200`, `message:read` `200`; Group `GET /api/groups` `304`, `GET /api/invitations` `304`, non-allowlisted LiveKit `GET /api/groups/0654edbb-.../calls/active` **`403`**. No Location or LiveKit writes were executed under personal Google accounts (synthetic `Owner A`/`Member B` full-stack writes were verified separately in Phase 10.2).
- **Deterministic Messaging test fix (`services/messaging-service/tests/socket-realtime.test.mjs`)**:
  - Preserved full `Promise.all([sA1, sB, sA2])` concurrency and untouched production transaction SQL (`002_messaging_transactions.up.sql`).
  - Derived expected pre-receipt watermarks directly from committed `bSentSeq` (`assert.equal(last_delivered_seq, bSentSeq)` & `assert.equal(last_read_seq, bSentSeq)`), verified exact `sender_id` attribution per committed `seq`, and added a deterministic `USER_A` follow-up (`seq = 5`) when `USER_B` wins `seq = 4` so `receipt:updated` is always exercised.
  - Repeated disposable `postgres:17-alpine` + `redis:7-alpine` suite (`--test-concurrency=1`, `0` skipped): **Run 1 `10/10`, Run 2 `10/10`, Run 3 `10/10` (`30/30`, `MSG_3X_ALL_PASSED=True`)**.
- **Final platform verification**:
  - **10/10** Docker containers running (`auth` `healthy` on `phase102-oauth-hardening`, `restarts=0`; `messaging` `restarts=2` pre-existing; all other `9` `restarts=0`).
  - All 6 REST health/`ready` endpoints `200` (`5001/api/auth/test`, `3002/health`, `5000/health`, `5004/health`, `5005/health`, `5005/ready`).
  - Both Redis instances reject unauthenticated `PING` with `NOAUTH Authentication required.`.
  - Auth **19/19**, Frontend **14/14**, lint **`0/0`**, build **`exit 0`**, `git diff --check` **`0`**, secret scan **`0` sensitive / `0` pattern hits (`125` paths)**.
  - Migration `004` stays **unapplied**; Approval 3 (destructive Google-specific lifecycle testing) stays **deferred**.

---

## Verification Status & Tracker (`CU-90`, `CU-91`, `CU-92`)

| ID | Scope | Status | Notes |
| --- | --- | --- | --- |
| `CU-90` | Backend Google OAuth integration (`oauth.service.js`, `/oauth/config`, `/oauth/complete`, migration `004`) | **Done** | `phase102-oauth-hardening` live (`234 ms` cold `googleEnabled: true`, `0` outbox errors), first-time provisioning (`...e768b0`) + returning linked reuse (`...fe932d`), `0` duplicate emails, Auth **19/19**. Optional migration `004` unapplied; live Google-only `PASSWORD_LOGIN_NOT_ENABLED` call & Approval 3 Google-specific suspension/deletion remain documented/deferred. |
| `CU-91` | Frontend Google OAuth button, PKCE callback, session/logout/refresh | **Done** | Desktop & Android manual Google sign-ins completed; `/logout` `200`, `/oauth/complete` `200`, `/me` `200`/`304`/`200`, prior `/refresh` `200`, Avatar PNG proof + `data-avatar-mode`, Google-only Password & Sign-In card, Frontend **14/14** + lint `0/0` + build `exit 0`. Note: Google-only `...e768b0` re-login on `phase102` and post-expiry `phase102` `/refresh` not yet separately observed. |
| `CU-92` | Cross-service Google session acceptance (Auth, Group, Messaging/WS, Media, Location, LiveKit) | **Partial — Core Read/WS + Full Synthetic Suite Verified** | Live Google session (`...fe932d`) verified on Auth, Group (read + `403` calling), and Messaging (read + 3 WS connections + `CheckUserStatus` `0`). Full write suite (Group/Direct+Group Messaging/WS/Media/Location/LiveKit + non-member `403`/`404`) passed on synthetic `Owner A`/`Member B` w/ cleanup. Deferred/unverified: Media/Location/LiveKit fixture writes & suspension/deletion directly under a Google-only JWT. |

> **Reminder:** `CU-09` stays **Done** and `CU-16` stays **None**. The synchronized 99-task OneDrive Excel tracker was not overwritten by the outdated 70-task local workbook.
