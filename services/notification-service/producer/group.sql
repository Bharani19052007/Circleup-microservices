CREATE FUNCTION group_service.capture_notification() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,group_service,pg_temp AS $$
DECLARE
  kind text;
  resource uuid;
  actor uuid;
  gid uuid;
  users uuid[] := '{}';
BEGIN
  IF TG_TABLE_NAME='group_invitations' THEN
    IF NEW.status <> 'PENDING' OR NEW.invite_type NOT IN ('EMAIL','PHONE') THEN RETURN NEW; END IF;
    kind := 'group.invitation_received'; resource := NEW.id; gid := NEW.group_id; actor := NEW.invited_by;
  ELSIF TG_TABLE_NAME='group_members' THEN
    IF TG_OP='DELETE' THEN
      kind := 'group.member_removed'; gid := OLD.group_id; actor := OLD.user_id;
    ELSE
      kind := 'group.member_joined'; gid := NEW.group_id; actor := NEW.user_id;
    END IF;
    resource := gid;
  ELSE
    IF (NEW.name,NEW.description,NEW.owner_id) IS NOT DISTINCT FROM (OLD.name,OLD.description,OLD.owner_id) THEN RETURN NEW; END IF;
    kind := 'group.updated'; gid := NEW.id; resource := gid;
  END IF;
  IF kind <> 'group.invitation_received' THEN
    SELECT array_agg(user_id ORDER BY user_id) INTO users FROM group_members WHERE group_id=gid AND user_id IS DISTINCT FROM actor;
    IF users IS NULL THEN RETURN NULL; END IF;
  END IF;
  PERFORM queue_notification('group-service',kind,actor,gid,
      CASE WHEN kind='group.invitation_received' THEN 'invitation' ELSE 'group' END,resource,users);
  RETURN NULL;
END $$;
REVOKE ALL ON FUNCTION group_service.capture_notification() FROM PUBLIC;
CREATE TRIGGER notify_invite AFTER INSERT ON group_service.group_invitations FOR EACH ROW EXECUTE FUNCTION group_service.capture_notification();
CREATE TRIGGER notify_membership AFTER INSERT OR DELETE ON group_service.group_members FOR EACH ROW EXECUTE FUNCTION group_service.capture_notification();
CREATE TRIGGER notify_group AFTER UPDATE OF name,description,owner_id ON group_service.groups FOR EACH ROW EXECUTE FUNCTION group_service.capture_notification();
ALTER TABLE group_service.group_invitations DISABLE TRIGGER notify_invite;
ALTER TABLE group_service.group_members DISABLE TRIGGER notify_membership;
ALTER TABLE group_service.groups DISABLE TRIGGER notify_group;
