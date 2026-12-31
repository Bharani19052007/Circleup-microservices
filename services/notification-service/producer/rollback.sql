-- After stopping only the new relay and disabling capture. Retain all queued records.
DO $$
DECLARE
  s text:=current_schema();
  rec record;
  relay text:='notification_relay_'||s;
BEGIN
  IF s NOT IN ('public','group_service','messaging_service','location_service','expense_service','payment_service')
    THEN RAISE EXCEPTION 'Invalid owner'; END IF;
  FOR rec IN SELECT c.oid::regclass AS rel,t.tgname FROM pg_trigger t
    JOIN pg_class c ON t.tgrelid=c.oid JOIN pg_proc p ON p.oid=t.tgfoid
    WHERE p.pronamespace=s::regnamespace AND p.proname IN ('capture_auth_notification','capture_notification')
    AND t.tgname IN ('notify_account','notify_security','notify_invite','notify_membership','notify_group',
      'notify_message','notify_pin','notify_sharing','forward_new_expense','forward_new_payment')
  LOOP
    EXECUTE format('DROP TRIGGER %I ON %s',rec.tgname,rec.rel);
  END LOOP;
  EXECUTE format('DROP POLICY IF EXISTS notification_relay_queue ON %I.notification_destinations',s);
  EXECUTE format('DROP FUNCTION %I.notification_decision_ready(bytea)',s);
  EXECUTE format('DROP FUNCTION %I.notification_resolve(uuid,uuid[]%s,bytea)',s,CASE WHEN s='group_service' THEN ',text,text' ELSE '' END);
  IF s='group_service' THEN
    DROP FUNCTION group_service.notification_context(uuid,jsonb,bytea);
    DROP FUNCTION group_service.notification_invite(uuid,uuid,uuid,uuid,bytea);
  END IF;
  EXECUTE format('REVOKE ALL PRIVILEGES ON %I.notification_destinations FROM %I',s,relay);
  IF s='public' AND EXISTS (SELECT FROM notification_migration_history WHERE version='002_notification_contacts') THEN
    REVOKE EXECUTE ON FUNCTION public.notification_verified_contacts(uuid,uuid,bytea) FROM notification_relay_public;
    DROP FUNCTION public.notification_verified_contacts(uuid,uuid,bytea);
  END IF;
  EXECUTE format('DROP FUNCTION %I.%I()',s,CASE WHEN s='public' THEN 'capture_auth_notification' ELSE 'capture_notification' END);
END $$;
