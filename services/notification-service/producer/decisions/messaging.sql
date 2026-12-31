-- Only bound, currently visible references can leave the source schema.
CREATE FUNCTION messaging_service.notification_resolve(uuid,uuid[],bytea)
RETURNS TABLE(event_id uuid,resource_id uuid,resource_type text,group_id uuid,event_type text,
              occurred_at text,membership_id uuid)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,messaging_service,pg_temp AS $decision$
    WITH r AS (
        SELECT event_id,owner_reference,envelope->>'resource_type' AS resource_type,
          (envelope->>'resource_id')::uuid AS resource,(envelope->>'group_id')::uuid AS gid,
          (envelope->>'actor_user_id')::uuid AS actor,envelope->>'event_type' AS kind,
          (envelope->>'occurred_at')::timestamptz AS ts
        FROM messaging_service.notification_destinations
        WHERE source_service='messaging-service' AND EXISTS (SELECT FROM messaging_service.notification_decision_verifier WHERE digest=sha256($3))
          AND cardinality($2) BETWEEN 1 AND 200
          AND $1=nullif(current_setting('app.current_user_id',true),'')::uuid
          AND destination='notification-service' AND event_id=ANY($2::uuid[])
          AND (envelope->'recipient_user_ids' ? $1::uuid::text OR envelope->'recipient_user_ids'='[]'::jsonb)
    ) SELECT event_id,resource AS resource_id,resource_type,gid AS group_id,kind AS event_type,
        to_char(ts AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS occurred_at,
        NULL::uuid AS membership_id
        FROM r WHERE EXISTS (SELECT 1 FROM messages m JOIN conversations c ON c.id=m.conversation_id
        JOIN conversation_participants cp ON cp.conversation_id=c.id
        WHERE m.id=r.owner_reference AND c.id=r.resource AND c.group_id IS NOT DISTINCT FROM r.gid
        AND cp.user_id=$1 AND cp.is_active AND cp.joined_at<=r.ts AND (cp.muted_until IS NULL OR cp.muted_until<=now())
        AND m.sender_id<>$1 AND m.deleted_at IS NULL);
$decision$;
