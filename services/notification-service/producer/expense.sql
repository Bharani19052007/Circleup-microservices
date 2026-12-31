-- Optional. Run only in the Expense producer after installing its destination table.
CREATE FUNCTION expense_service.capture_notification() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,expense_service,pg_temp AS $$
DECLARE
  users uuid[];
  resource uuid;
  kind text;
  event_name text;
BEGIN
  IF NEW.event_type IN ('expense.created','expense.updated') THEN
    kind := 'expense';
    event_name := NEW.event_type;
    resource := (NEW.payload->>'expenseId')::uuid;
    SELECT array_agg(DISTINCT user_id) INTO users FROM expense_participants
      WHERE expense_id=resource AND group_id=NEW.group_id AND is_included;
  ELSIF NEW.event_type IN ('settlement.recorded','settlement.confirmed') THEN
    kind := 'settlement';
    event_name := CASE NEW.event_type WHEN 'settlement.recorded' THEN 'expense.settlement_requested'
      ELSE 'expense.settlement_confirmed' END;
    resource := (NEW.payload->>'settlementId')::uuid;
    SELECT ARRAY[from_user_id,to_user_id] INTO users FROM expense_settlements
      WHERE id=resource AND group_id=NEW.group_id;
  ELSE RETURN NEW;
  END IF;
  IF cardinality(users)>0 THEN
    INSERT INTO notification_destinations(source_service,event_id,destination,envelope)
      VALUES('expense-service',NEW.id,'notification-service',jsonb_build_object(
        'schema_version','1.0','source_service','expense-service','event_id',NEW.id,'event_type',event_name,
        'resource_type',kind,'resource_id',resource,'group_id',NEW.group_id,'recipient_user_ids',users,
        'occurred_at',to_char(now() AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"')));
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER forward_new_expense AFTER INSERT ON expense_service.expense_event_outbox
FOR EACH ROW EXECUTE FUNCTION expense_service.capture_notification();
REVOKE ALL ON FUNCTION expense_service.capture_notification() FROM PUBLIC;
ALTER TABLE expense_service.expense_event_outbox DISABLE TRIGGER forward_new_expense;
