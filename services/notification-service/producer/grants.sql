-- Execute only through migrate.js, inside the source transaction.
DO $$
DECLARE
  s text := current_schema();
  relay text := 'notification_relay_'||s;
  fn text;
  fns text[];
  other_role text;
  expected_source text;
BEGIN
  IF s NOT IN ('public','group_service','messaging_service','location_service','expense_service','payment_service')
    THEN RAISE EXCEPTION 'Invalid owner'; END IF;
  IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname=relay) THEN
    EXECUTE format('CREATE ROLE %I NOLOGIN NOSUPERUSER NOCREATEROLE NOCREATEDB NOBYPASSRLS NOINHERIT',relay);
  END IF;
  IF EXISTS (SELECT FROM pg_roles WHERE rolname=relay AND (rolsuper OR rolbypassrls OR rolcanlogin OR rolcreaterole OR rolcreatedb OR rolreplication))
     OR EXISTS (SELECT FROM pg_auth_members WHERE member=relay::regrole)
     OR has_schema_privilege(relay,s,'CREATE')
     OR EXISTS (SELECT FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
        WHERE n.nspname IN ('public','auth','group_service','messaging_service','location_service','expense_service','payment_service')
        AND c.relkind IN ('r','p') AND NOT (n.nspname=s AND c.relname='notification_destinations')
        AND (has_any_column_privilege(relay,c.oid,'SELECT,INSERT,UPDATE,REFERENCES')
          OR has_table_privilege(relay,c.oid,'DELETE,TRUNCATE,TRIGGER')))
    THEN RAISE EXCEPTION 'Unsafe relay role or legacy grants'; END IF;
  EXECUTE format('GRANT USAGE ON SCHEMA %I TO %I',s,relay);
  EXECUTE format('ALTER TABLE %I.notification_destinations ENABLE ROW LEVEL SECURITY',s);
  expected_source:=CASE WHEN s='public' THEN 'auth-user-service' ELSE replace(s,'_','-') END;
  EXECUTE format('CREATE POLICY notification_relay_queue ON %I.notification_destinations FOR ALL TO %I
    USING (destination=''notification-service'' AND source_service=%L)
    WITH CHECK (destination=''notification-service'' AND source_service=%L)',s,relay,expected_source,expected_source);
  EXECUTE format('GRANT SELECT,UPDATE(status,attempts,lease_token,lease_expires_at,next_attempt_at) ON %I.notification_destinations TO %I',s,relay);
  fns:=CASE WHEN s='group_service' THEN ARRAY['notification_resolve(uuid,uuid[],text,text,bytea)',
      'notification_context(uuid,jsonb,bytea)','notification_invite(uuid,uuid,uuid,uuid,bytea)']
      ELSE ARRAY['notification_resolve(uuid,uuid[],bytea)'] END;
  EXECUTE format('CREATE FUNCTION %I.notification_decision_ready(bytea) RETURNS boolean
      LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS
      $check$ SELECT EXISTS (SELECT FROM %I.notification_decision_verifier WHERE digest=sha256($1)) $check$',s,s);
  fns:=array_append(fns,'notification_decision_ready(bytea)');
  FOREACH fn IN ARRAY fns LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %I.%s FROM PUBLIC',s,fn);
    FOR other_role IN SELECT rolname FROM pg_roles WHERE rolname IN ('anon','authenticated','service_role') LOOP
      EXECUTE format('REVOKE ALL ON FUNCTION %I.%s FROM %I',s,fn,other_role);
    END LOOP;
    EXECUTE format('GRANT EXECUTE ON FUNCTION %I.%s TO %I',s,fn,relay);
  END LOOP;
END $$;
