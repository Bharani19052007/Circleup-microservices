-- Only bound, currently visible references can leave the source schema.
CREATE FUNCTION location_service.notification_resolve(uuid,uuid[],bytea)
RETURNS TABLE(event_id uuid,resource_id uuid,resource_type text,group_id uuid,event_type text,
              occurred_at text,membership_id uuid)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,location_service,pg_temp AS $decision$
    WITH r AS (
        SELECT event_id,owner_reference,envelope->>'resource_type' AS resource_type,
          (envelope->>'resource_id')::uuid AS resource,(envelope->>'group_id')::uuid AS gid,
          (envelope->>'actor_user_id')::uuid AS actor,envelope->>'event_type' AS kind,
          (envelope->>'occurred_at')::timestamptz AS ts
        FROM location_service.notification_destinations
        WHERE source_service='location-service' AND EXISTS (SELECT FROM location_service.notification_decision_verifier WHERE digest=sha256($3))
          AND cardinality($2) BETWEEN 1 AND 200
          AND $1=nullif(current_setting('app.current_user_id',true),'')::uuid
          AND destination='notification-service' AND event_id=ANY($2::uuid[])
          AND (envelope->'recipient_user_ids' ? $1::uuid::text OR envelope->'recipient_user_ids'='[]'::jsonb)
    ) SELECT event_id,resource AS resource_id,resource_type,gid AS group_id,kind AS event_type,
        to_char(ts AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS occurred_at,
        owner_reference AS membership_id
        FROM r WHERE r.actor<>$1 AND r.owner_reference IS NOT NULL AND CASE WHEN r.kind='location.pin_created'
        THEN EXISTS(SELECT 1 FROM location_pins WHERE id=r.resource AND group_id=r.gid AND user_id=r.actor AND membership_id=r.owner_reference)
        ELSE EXISTS(SELECT 1 FROM live_locations WHERE id=r.resource AND group_id=r.gid AND user_id=r.actor
        AND membership_id=r.owner_reference AND is_active AND expires_at>now() AND started_at<=r.ts) END;
$decision$;
