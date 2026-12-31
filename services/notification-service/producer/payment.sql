-- Optional. Run only in the Payment producer after installing its destination table.
CREATE FUNCTION payment_service.capture_notification() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,payment_service,pg_temp AS $$
DECLARE
  users uuid[];
  resource uuid;
  event_name text := NEW.event_type;
BEGIN
  IF event_name='payment.refunded' THEN
    SELECT payment_request_id,ARRAY[payer_user_id,recipient_user_id] INTO resource,users FROM payment_transactions
      WHERE id=(NEW.payload->>'paymentTransactionId')::uuid AND group_id=NEW.group_id;
  ELSIF event_name IN ('payment.request_created','payment.confirmed','payment.failed') THEN
    IF event_name='payment.request_created' THEN event_name:='payment.requested'; END IF;
    resource := (NEW.payload->>'paymentRequestId')::uuid;
    SELECT ARRAY[payer_user_id,recipient_user_id] INTO users FROM payment_requests
      WHERE id=resource AND group_id=NEW.group_id;
  ELSE RETURN NEW;
  END IF;
  IF cardinality(users)>0 THEN
    INSERT INTO notification_destinations(source_service,event_id,destination,envelope)
      VALUES('payment-service',NEW.id,'notification-service',jsonb_build_object(
        'schema_version','1.0','source_service','payment-service','event_id',NEW.id,'event_type',event_name,
        'resource_type','payment_request','resource_id',resource,'group_id',NEW.group_id,'recipient_user_ids',users,
        'occurred_at',to_char(now() AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"')));
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER forward_new_payment AFTER INSERT ON payment_service.payment_event_outbox
FOR EACH ROW EXECUTE FUNCTION payment_service.capture_notification();
REVOKE ALL ON FUNCTION payment_service.capture_notification() FROM PUBLIC;
ALTER TABLE payment_service.payment_event_outbox DISABLE TRIGGER forward_new_payment;
