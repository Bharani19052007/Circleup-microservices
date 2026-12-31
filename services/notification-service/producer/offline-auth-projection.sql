-- Optional Auth-owner review only. No managed hooks, writes, passwords or unconfirmed addresses.
-- Never apply without explicit permission from the managed database owner.
CREATE FUNCTION public.notification_verified_contacts(recipient uuid, event uuid, capability bytea)
RETURNS TABLE(email text,phone text) LANGUAGE sql STABLE SECURITY DEFINER
SET search_path='' AS $$
  SELECT CASE WHEN u.email_confirmed_at IS NOT NULL THEN encode(sha256(convert_to(event::text || lower(u.email::text),'UTF8')),'hex') END,
         CASE WHEN u.phone_confirmed_at IS NOT NULL THEN encode(sha256(convert_to(event::text || u.phone::text,'UTF8')),'hex') END
    FROM auth.users u JOIN public.profiles p ON p.id=u.id
   WHERE u.id=recipient AND p.status='active'
     AND EXISTS (SELECT FROM public.notification_decision_verifier WHERE digest=sha256(capability))
     AND recipient=NULLIF(current_setting('app.current_user_id',true),'')::uuid;
$$;
REVOKE ALL ON FUNCTION public.notification_verified_contacts(uuid,uuid,bytea) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.notification_verified_contacts(uuid,uuid,bytea) TO notification_relay_public;
