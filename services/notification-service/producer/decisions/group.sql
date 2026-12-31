-- Only bound, currently visible references can leave the source schema.
CREATE FUNCTION group_service.notification_resolve(uuid,uuid[],text,text,bytea)
RETURNS TABLE(event_id uuid,resource_id uuid,resource_type text,group_id uuid,event_type text,
              occurred_at text,membership_id uuid)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,group_service,pg_temp AS $decision$
    WITH r AS (
        SELECT event_id,owner_reference,envelope->>'resource_type' AS resource_type,
          (envelope->>'resource_id')::uuid AS resource,(envelope->>'group_id')::uuid AS gid,
          (envelope->>'actor_user_id')::uuid AS actor,envelope->>'event_type' AS kind,
          (envelope->>'occurred_at')::timestamptz AS ts
        FROM group_service.notification_destinations
        WHERE source_service='group-service' AND EXISTS (SELECT FROM group_service.notification_decision_verifier WHERE digest=sha256($5))
          AND cardinality($2) BETWEEN 1 AND 200
          AND $1=nullif(current_setting('app.current_user_id',true),'')::uuid
          AND destination='notification-service' AND event_id=ANY($2::uuid[])
          AND (envelope->'recipient_user_ids' ? $1::uuid::text OR envelope->'recipient_user_ids'='[]'::jsonb)
    ) SELECT event_id,resource AS resource_id,resource_type,gid AS group_id,kind AS event_type,
        to_char(ts AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS occurred_at,
        NULL::uuid AS membership_id
        FROM r WHERE CASE WHEN r.kind='group.invitation_received' THEN EXISTS (
        SELECT 1 FROM group_invitations i WHERE i.id=r.resource AND i.group_id=r.gid AND i.status='PENDING'
        AND i.expires_at>now() AND i.invited_by<>$1 AND (
            (invite_type='EMAIL' AND lower(i.recipient)=lower($3)) OR (invite_type='PHONE' AND i.recipient=$4)))
        ELSE EXISTS(SELECT 1 FROM group_members m WHERE m.group_id=r.gid AND m.user_id=$1 AND m.joined_at<=r.ts) END;
$decision$;

CREATE FUNCTION group_service.notification_context(uuid,jsonb,bytea)
RETURNS TABLE(event_id uuid)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $context$
    SELECT x.event_id FROM jsonb_to_recordset($2) AS x(
        event_id uuid,group_id uuid,occurred_at timestamptz,membership_id uuid)
        JOIN group_service.group_members m ON m.user_id=$1 AND m.group_id=x.group_id AND m.joined_at<=x.occurred_at
        WHERE $1=nullif(current_setting('app.current_user_id',true),'')::uuid
          AND EXISTS (SELECT FROM group_service.notification_decision_verifier WHERE digest=sha256($3))
          AND jsonb_array_length($2) BETWEEN 1 AND 200 AND x.event_id IS NOT NULL
          AND x.occurred_at<=clock_timestamp() AND (x.membership_id IS NULL OR EXISTS(SELECT 1 FROM group_service.group_members actor
            WHERE actor.id=x.membership_id AND actor.group_id=x.group_id));
$context$;

CREATE FUNCTION group_service.notification_invite(uuid,uuid,uuid,uuid,bytea)
RETURNS TABLE(kind text,contact text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $invite$
    SELECT lower(i.invite_type) AS kind,
            encode(sha256(convert_to($1::text || CASE WHEN i.invite_type='EMAIL' THEN lower(i.recipient) ELSE i.recipient END,'UTF8')),'hex') AS contact
            FROM group_service.group_invitations i JOIN group_service.notification_destinations d
              ON d.event_id=$1 AND d.destination='notification-service' AND d.envelope->>'resource_id'=i.id::text
            WHERE i.id=$2 AND i.group_id=$3 AND i.invited_by<>$4 AND i.status='PENDING' AND i.expires_at>clock_timestamp()
            AND i.invite_type IN ('EMAIL','PHONE') AND d.envelope->>'event_type'='group.invitation_received'
            AND d.source_service='group-service' AND d.envelope->>'resource_type'='invitation'
            AND d.envelope->>'group_id'=i.group_id::text
            AND EXISTS (SELECT FROM group_service.notification_decision_verifier WHERE digest=sha256($5))
            AND $4=nullif(current_setting('app.current_user_id',true),'')::uuid;
$invite$;
