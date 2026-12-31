-- Optional source-owned table. Apply separately in each producer's private search_path.
-- No historical SELECT, backfill or dependency on the existing local dispatcher.
-- Empty until separately provisioned by the owner. The relay has no access.
CREATE TABLE notification_decision_verifier (
 singleton boolean PRIMARY KEY DEFAULT true CHECK (singleton),
 digest bytea NOT NULL CHECK (octet_length(digest)=32)
);
REVOKE ALL ON notification_decision_verifier FROM PUBLIC;
CREATE TABLE notification_destinations (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
 source_service text NOT NULL, event_id uuid NOT NULL, destination text NOT NULL,
 envelope jsonb NOT NULL, owner_reference uuid, status text NOT NULL DEFAULT 'pending' CHECK(status IN ('pending','leased','sent','failed')),
 attempts int NOT NULL DEFAULT 0, max_attempts int NOT NULL DEFAULT 8,
 lease_token uuid, lease_expires_at timestamptz, next_attempt_at timestamptz NOT NULL DEFAULT now(),
 UNIQUE(source_service,event_id,destination)
);
CREATE INDEX notification_destination_due ON notification_destinations(next_attempt_at,id) WHERE status IN ('pending','leased');
REVOKE ALL ON notification_destinations FROM PUBLIC;
CREATE FUNCTION queue_notification(src text,kind text,actor uuid,gid uuid,resource_kind text,
    resource uuid,users uuid[],owner_ref uuid DEFAULT NULL) RETURNS void
LANGUAGE plpgsql SET search_path FROM CURRENT AS $$
DECLARE eid uuid; pos int;
BEGIN
  FOR pos IN 0..greatest(0,(cardinality(users)-1)/200) LOOP
    eid:=gen_random_uuid();
    INSERT INTO notification_destinations(source_service,event_id,destination,owner_reference,envelope)
      VALUES(src,eid,'notification-service',owner_ref,jsonb_strip_nulls(jsonb_build_object(
        'schema_version','1.0','source_service',src,'event_id',eid,'event_type',kind,
        'actor_user_id',actor,'resource_type',resource_kind,'resource_id',resource,'group_id',gid,
        'recipient_user_ids',users[pos*200+1:pos*200+200],
        'occurred_at',to_char(clock_timestamp() AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"'))));
  END LOOP;
END $$;
REVOKE ALL ON FUNCTION queue_notification(text,text,uuid,uuid,text,uuid,uuid[],uuid) FROM PUBLIC;
DO $$
DECLARE r text;
BEGIN
  FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('anon','authenticated','service_role') LOOP
    EXECUTE format('REVOKE ALL ON notification_decision_verifier FROM %I',r);
    EXECUTE format('REVOKE ALL ON notification_destinations FROM %I',r);
    EXECUTE format('REVOKE ALL ON FUNCTION queue_notification(text,text,uuid,uuid,text,uuid,uuid[],uuid) FROM %I',r);
  END LOOP;
END $$;
