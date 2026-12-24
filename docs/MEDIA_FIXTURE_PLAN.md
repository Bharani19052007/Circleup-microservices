# Disposable Media Database & Storage Fixture Plan (For Approval)

Status: **AWAITING APPROVAL** — Do not create, modify, or delete any rows/objects in shared Supabase databases or storage buckets until approved.

## Purpose

The isolated live Docker Group→Media test (`circleup-media-service:grpc-tls-v3`, **22/22 passing**) verified TLS, hostname checking, CA validation, authentication, metadata/UUID/unknown-RPC rejection, and empty-UUID Supabase reads. Because all 10 existing rows in Media's shared `media` table use non-UUID string IDs (`group_id` lengths 6/8; `uploaded_by` lengths 5/7) and `group_profile_media` has 0 rows, the following remain **unverified live**:

1. Populated UUID reads (`GetGroupStorageUsage`, `GetGroupMediaCount`, `GetGroupMediaSummary`, `GetMemberStorageUsage`, `GetGroupMedia`, `GetGroupProfileMedia`) including non-zero byte aggregation, thumbnail URL generation, and signed download URLs.
2. Live mutation RPCs (`UpdateGroupProfileMedia`, `DeleteGroupProfileMedia`, `DeleteGroupMedia`) and their storage/DB consistency.

## Recommended Disposable Environment

Use a **separate disposable Supabase dev project** (or isolated temporary project/branch) with **no** shared user data and **no** production credentials:

- Bucket: `circle-up` (private, matching `services/media-service/src/services/mediaService.js`).
- Tables (matching `mediaService.js` queries):
  - `media`: `id` (uuid PK), `group_id` (uuid), `uploaded_by` (uuid), `file_path` (text), `thumbnail_path` (text nullable), `file_name` (text), `file_size` (bigint), `thumbnail_size` (bigint nullable), `mime_type` (text), `created_at` (timestamptz).
  - `group_profile_media`: `group_id` (uuid PK), `media_id` (uuid FK/ref to `media.id`), `updated_at` (timestamptz).
- Dedicated disposable test env file (never committed, stored outside repo) pointing ONLY to the disposable project's `SUPABASE_URL` and `SUPABASE_SECRET_KEY`.
- Reuse the isolated Docker network pattern (`circleup-media-verify-net` with `circleup-media-service:grpc-tls-v3` and read-only `media-integration-tls` mount) and remove the temporary container/network after testing.

## Test Fixtures (All Fresh UUIDs)

- `GROUP_A_ID` (uuid): populated group with 2 uploaded test images (small synthetic PNG/JPEG generated at test time, e.g. 1×1 px):
  - `MEDIA_1_ID` uploaded by `USER_1_ID` (with WebP thumbnail)
  - `MEDIA_2_ID` uploaded by `USER_2_ID` (with thumbnail omitted/`null` to verify empty `thumbnail_url` path)
  - `group_profile_media` row pointing `GROUP_A_ID` → `MEDIA_1_ID`
- `GROUP_B_ID` (uuid): control group with 1 image `MEDIA_3_ID` uploaded by `USER_1_ID` (must remain intact after `DeleteGroupMedia(GROUP_A_ID)`!).

## Verification Matrix

1. **Read-only populated RPCs** (via Group `media.client.js` + `peer.client.js` over TLS):
   - `GetGroupStorageUsage(GROUP_A_ID)` == sum of `file_size + coalesce(thumbnail_size, 0)` for `MEDIA_1_ID` + `MEDIA_2_ID`.
   - `GetGroupMediaCount(GROUP_A_ID)` == `2`.
   - `GetGroupMediaSummary(GROUP_A_ID)` matches count & bytes.
   - `GetMemberStorageUsage(GROUP_A_ID, USER_1_ID)` equals `MEDIA_1_ID` only (not `MEDIA_2_ID` or `GROUP_B_ID`).
   - `GetGroupMedia(GROUP_A_ID)` returns 2 items with non-empty signed URLs (probe HTTP `HEAD`/`GET` returns 200 without logging URLs), thumbnail URL present on `MEDIA_1_ID` and empty on `MEDIA_2_ID`.
   - `GetGroupProfileMedia(GROUP_A_ID)` returns `MEDIA_1_ID` and valid signed URL.
2. **Mutation RPCs** (disposable project ONLY):
   - `UpdateGroupProfileMedia(GROUP_A_ID, MEDIA_3_ID)` fails with `NOT_FOUND` (cross-group protection).
   - `UpdateGroupProfileMedia(GROUP_A_ID, MEDIA_2_ID)` succeeds and `GetGroupProfileMedia(GROUP_A_ID)` returns `MEDIA_2_ID`.
   - `DeleteGroupProfileMedia(GROUP_A_ID)` succeeds and `GetGroupProfileMedia(GROUP_A_ID)` returns empty; repeat call is idempotent.
   - `DeleteGroupMedia(GROUP_A_ID)` removes `MEDIA_1_ID` & `MEDIA_2_ID` from DB and Storage (`deleted_count=2`), leaves `GROUP_B_ID` / `MEDIA_3_ID` intact; repeat call returns `deleted_count=0`.
3. **Teardown**:
   - Delete `GROUP_B_ID` media/objects, remove temporary Docker containers/networks, verify bucket & tables empty.

## Decision Needed

Approve one of:
- **(Recommended)** Provision a disposable Supabase dev project/bucket for Media integration testing.
- Run against an explicitly approved temporary UUID namespace in dev (requires explicit written confirmation before any write/delete).
