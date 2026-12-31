CREATE FUNCTION location_service.capture_notification() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,location_service,pg_temp AS $$
DECLARE kind text;
BEGIN
  IF NEW.membership_id IS NULL THEN RETURN NEW; END IF;
  IF TG_TABLE_NAME='live_locations' THEN
    IF NOT NEW.is_active OR NEW.expires_at<=now() THEN RETURN NEW; END IF;
    IF TG_OP='UPDATE' AND OLD.is_active AND OLD.expires_at>now() AND OLD.membership_id=NEW.membership_id THEN RETURN NEW; END IF;
    kind:='location.sharing_started';
  ELSE kind:='location.pin_created';
  END IF;
  PERFORM queue_notification('location-service',kind,NEW.user_id,NEW.group_id,
      TG_TABLE_NAME,NEW.id,'{}',NEW.membership_id);
  RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION location_service.capture_notification() FROM PUBLIC;
CREATE TRIGGER notify_pin AFTER INSERT ON location_service.location_pins FOR EACH ROW EXECUTE FUNCTION location_service.capture_notification();
CREATE TRIGGER notify_sharing AFTER INSERT OR UPDATE ON location_service.live_locations FOR EACH ROW EXECUTE FUNCTION location_service.capture_notification();
ALTER TABLE location_service.location_pins DISABLE TRIGGER notify_pin;
ALTER TABLE location_service.live_locations DISABLE TRIGGER notify_sharing;
