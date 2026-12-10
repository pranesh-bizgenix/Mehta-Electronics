-- Extend existing reservations and receipt custody; no new masters or tables.
ALTER TABLE crm_quote_reservations ADD COLUMN sales_order_line_id integer;
ALTER TABLE crm_quote_reservations ALTER COLUMN availability_line_id DROP NOT NULL;
ALTER TABLE crm_quote_reservations ADD CONSTRAINT crm_reservation_origin CHECK
 ((availability_line_id IS NOT NULL AND sales_order_line_id IS NULL) OR
  (availability_line_id IS NULL AND sales_order_line_id IS NOT NULL AND sales_order_id IS NOT NULL));
ALTER TABLE crm_quote_reservations ADD CONSTRAINT crm_reservation_order_line
 FOREIGN KEY(sales_order_line_id,sales_order_id) REFERENCES sales_order_lines(id,sales_order_id);
CREATE UNIQUE INDEX crm_reservation_active_order_line ON crm_quote_reservations(sales_order_line_id)
 WHERE sales_order_line_id IS NOT NULL AND status IN ('ACTIVE','TRANSFERRED');
CREATE UNIQUE INDEX crm_order_booking_request_once ON crm_order_events((public_detail->>'requestKey'))
 WHERE action='STOCK_BOOKING';
ALTER TABLE warehouse_receipt_lots ADD COLUMN source_reconciliation jsonb
 CHECK(source_reconciliation IS NULL OR (jsonb_typeof(source_reconciliation)='object' AND source_reconciliation ?& ARRAY['requestKey','requestHash','reviewerId','voucherRecordId','voucherLineIndex','stockRecordId','quantity','movementIdentity']));
CREATE INDEX warehouse_lot_receipt_source ON warehouse_receipt_lots(company_id,item_id,(source_reconciliation->>'movementIdentity')) WHERE source_reconciliation IS NOT NULL;
CREATE UNIQUE INDEX warehouse_receipt_reconcile_retry ON warehouse_receipt_lots((source_reconciliation->>'requestKey')) WHERE source_reconciliation IS NOT NULL;
CREATE FUNCTION guard_order_line_reservation() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 IF NEW.sales_order_line_id IS NOT NULL AND NOT EXISTS(
  SELECT 1 FROM sales_order_lines l JOIN crm_order_workflows w ON w.sales_order_id=l.sales_order_id
  WHERE l.id=NEW.sales_order_line_id AND l.sales_order_id=NEW.sales_order_id AND l.item_id=NEW.item_id AND l.uom=NEW.uom
   AND NOT l.is_deleted AND l.status='ACTIVE' AND w.public_snapshot->>'companyId'=NEW.company_id::text
 ) THEN RAISE EXCEPTION 'Reservation must match its active company, order line, item and unit'; END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER order_line_reservation_guard BEFORE INSERT OR UPDATE ON crm_quote_reservations FOR EACH ROW EXECUTE FUNCTION guard_order_line_reservation();

CREATE OR REPLACE FUNCTION guard_warehouse_custody() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 IF TG_OP IN ('DELETE','TRUNCATE') OR current_setting('mehta.warehouse_write',true) IS DISTINCT FROM 'authorized'
 OR nullif(current_setting('mehta.actor_id',true),'') IS NULL OR length(trim(coalesce(current_setting('mehta.audit_reason',true),'')))<3 THEN RAISE EXCEPTION 'Use the audited warehouse workflow'; END IF;
 IF TG_OP='UPDATE' THEN
  IF TG_TABLE_NAME='warehouse_receipt_lots' THEN
  IF NEW.source_reconciliation IS DISTINCT FROM OLD.source_reconciliation THEN
   IF current_setting('mehta.stock_receipt_reconcile',true) IS DISTINCT FROM 'authorized' OR OLD.source_reconciliation IS NOT NULL OR OLD.status<>'AVAILABLE'
    OR (to_jsonb(NEW)-'source_reconciliation') IS DISTINCT FROM (to_jsonb(OLD)-'source_reconciliation')
    OR (NEW.source_reconciliation->>'reviewerId') IS DISTINCT FROM current_setting('mehta.actor_id',true)
    OR NEW.created_by::text=current_setting('mehta.actor_id',true) THEN RAISE EXCEPTION 'Use independent immutable receipt-source reconciliation'; END IF;
   RETURN NEW;
  END IF;
  END IF;
  IF TG_TABLE_NAME='warehouse_order_controls' THEN RAISE EXCEPTION 'Packing activation evidence is immutable'; END IF;
  IF TG_TABLE_NAME='warehouse_receipt_lots' THEN
   IF (to_jsonb(NEW)-ARRAY['status','verified_by','verified_at','review_reason']) IS DISTINCT FROM (to_jsonb(OLD)-ARRAY['status','verified_by','verified_at','review_reason']) OR OLD.status<>'PENDING_REVIEW' OR NEW.status NOT IN ('AVAILABLE','REJECTED') OR NEW.verified_by=NEW.created_by OR NEW.verified_by::text IS DISTINCT FROM current_setting('mehta.actor_id',true) THEN RAISE EXCEPTION 'An independent reviewer must confirm immutable receipt custody'; END IF;
  END IF;
  IF TG_TABLE_NAME='warehouse_lot_serials' THEN
   IF (to_jsonb(NEW)-'status') IS DISTINCT FROM (to_jsonb(OLD)-'status') OR OLD.status<>'PENDING' OR NEW.status NOT IN ('ACTIVE','REJECTED') THEN RAISE EXCEPTION 'Serial identities are immutable'; END IF;
  END IF;
  IF TG_TABLE_NAME IN ('warehouse_pick_allocations','warehouse_allocated_serials') THEN
   IF (to_jsonb(NEW)-'status') IS DISTINCT FROM (to_jsonb(OLD)-'status') OR OLD.status<>'RESERVED' OR NEW.status NOT IN ('CONSUMED','RELEASED') THEN RAISE EXCEPTION 'Only consumption or release of a reserved allocation is permitted'; END IF;
  END IF;
 END IF;
 RETURN NEW;
END $$;
