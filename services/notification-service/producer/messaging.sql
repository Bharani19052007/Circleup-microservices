CREATE FUNCTION messaging_service.capture_notification() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,messaging_service,pg_temp AS $$
DECLARE users uuid[]; gid uuid;
BEGIN
  IF NEW.type='system' OR NEW.deleted_at IS NOT NULL THEN RETURN NEW; END IF;
  SELECT group_id INTO gid FROM conversations WHERE id=NEW.conversation_id;
  SELECT array_agg(user_id ORDER BY user_id) INTO users FROM conversation_participants
    WHERE conversation_id=NEW.conversation_id AND user_id<>NEW.sender_id AND is_active
    AND (muted_until IS NULL OR muted_until<=now());
  IF users IS NOT NULL THEN
    PERFORM queue_notification('messaging-service','messaging.new_message',NEW.sender_id,gid,
      'conversation',NEW.conversation_id,users,NEW.id);
  END IF;
  RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION messaging_service.capture_notification() FROM PUBLIC;
CREATE TRIGGER notify_message AFTER INSERT ON messaging_service.messages FOR EACH ROW EXECUTE FUNCTION messaging_service.capture_notification();
ALTER TABLE messaging_service.messages DISABLE TRIGGER notify_message;
