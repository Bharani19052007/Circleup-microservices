-- Profile only. The optional GoTrue trigger is isolated in synthetic tests.
CREATE FUNCTION public.capture_auth_notification() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
BEGIN
  IF TG_TABLE_NAME='profiles' THEN
    IF NEW.status='active' AND OLD.status='suspended' THEN
      PERFORM public.queue_notification('auth-user-service','auth.security_alert',NEW.id,NULL,'account',NEW.id,ARRAY[NEW.id]);
    END IF;
  ELSE
    IF OLD.encrypted_password IS DISTINCT FROM NEW.encrypted_password AND NEW.encrypted_password IS NOT NULL THEN
      PERFORM public.queue_notification('auth-user-service','auth.password_changed',NEW.id,NULL,'account',NEW.id,ARRAY[NEW.id]);
    END IF;
    IF NEW.last_sign_in_at IS NOT NULL AND NEW.last_sign_in_at IS DISTINCT FROM OLD.last_sign_in_at THEN
      PERFORM public.queue_notification('auth-user-service','auth.new_signin',NEW.id,NULL,'account',NEW.id,ARRAY[NEW.id]);
    END IF;
  END IF;
  RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION public.capture_auth_notification() FROM PUBLIC;
CREATE TRIGGER notify_account AFTER UPDATE OF status ON public.profiles FOR EACH ROW EXECUTE FUNCTION public.capture_auth_notification();
ALTER TABLE public.profiles DISABLE TRIGGER notify_account;
