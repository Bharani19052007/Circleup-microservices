# CircleUp development cleanup worker

Use a disposable development database for both services. Confirm the Group database client uses the group_service schema. The overlay assumes your existing image tag, work directory, network and Group environment file. Only the public CA file is mounted. The worker inherits the Group environment for local testing. Give it a dedicated minimal secret configuration before production.

1. Place the files at their matching paths in CircleUp-Team. Confirm the Dockerfile ignore rules include the new worker in src.
2. In the Group Supabase SQL editor run migration 014 once as the schema owner after 013. This enables future cleanup events immediately. It performs no backfill.
3. Run in PowerShell from the project root with both certificate directory variables set.

~~~powershell
$compose = @('-f','docker-compose.yml','-f','compose.cleanup.yaml')
docker compose @compose config --quiet
docker compose @compose build group-service
docker compose @compose up -d --no-deps location-cleanup-worker
docker compose @compose logs --tail 30 location-cleanup-worker
~~~

Use both Compose files for subsequent operations. Keep Location and Group running. The worker is a separate process. No server.js edits are needed.

4. Inspect jobs using the Group SQL editor.

~~~sql
select operation, coalesce(outcome,'pending') as state, attempts, last_error, created_at
from group_service.location_cleanup_outbox order by created_at desc limit 20;
~~~

5. Use two disposable groups and test accounts. Confirm a denied removal creates no event. Start sharing in both groups. Remove a member in one group and verify sharing stops only there. Repeat with a voluntary leave. Delete a disposable group with active sharing and a pin and confirm both disappear in Location storage. Check the other group stays intact. Test retry by stopping Location in this isolated environment before a removal, then restarting it. Confirm attempts increase and the job finishes. Do not use real member data.

Delivery is at least once. Repeated calls must be safe. A job runs with a 60-second lease. Reported failures retry with backoff until attempt eight. Monitor failed and review rows. A worker crash can cause an extra delivery. Group deletes should use ON DELETE CASCADE for memberships. Triggers cover all row deletes, including administrative ones. No cleanup is generated on TRUNCATE.

A rejoin seen at claim time sends the event to review. A rejoin during the RPC still races. Before production, extend Location to associate sharing with a membership generation and enforce it on stop. Enforce access immediately even while cleanup is pending. Add monitoring, retention and a reviewed recovery procedure. Stop the worker before troubleshooting with docker compose @compose stop location-cleanup-worker. Stopping preserves pending jobs and leaves the triggers active.
