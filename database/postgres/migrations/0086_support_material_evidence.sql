-- Original support evidence extends the existing custody case, not stock or claims.
CREATE TABLE crm_material_evidence (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
 case_id uuid NOT NULL REFERENCES crm_material_cases(id),
 event_id uuid REFERENCES crm_material_events(id),
 request_key uuid NOT NULL UNIQUE,
 request_hash char(64) NOT NULL CHECK(request_hash ~ '^[0-9a-f]{64}$'),
 kind text NOT NULL CHECK(kind IN ('RECEIPT_PHOTO','INSPECTION_REPORT','SUPPLIER_ACK','DELIVERY_PROOF','OTHER')),
 name text NOT NULL CHECK(length(name) BETWEEN 1 AND 200),
 mime text NOT NULL CHECK(mime IN ('application/pdf','image/png','image/jpeg')),
 bytes bytea NOT NULL,
 size integer NOT NULL CHECK(size BETWEEN 1 AND 2097152 AND size=octet_length(bytes)),
 sha256 char(64) NOT NULL CHECK(sha256 ~ '^[0-9a-f]{64}$'),
 status text NOT NULL DEFAULT 'ACTIVE' CHECK(status IN ('ACTIVE','ARCHIVED')),
 version integer NOT NULL DEFAULT 1 CHECK(version>0),
 created_by integer NOT NULL REFERENCES users(id),
 created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 archived_by integer REFERENCES users(id),archived_at timestamptz,
 archive_reason text,
 UNIQUE(case_id,sha256),
 CHECK((status='ACTIVE' AND archived_by IS NULL AND archived_at IS NULL AND archive_reason IS NULL)
    OR (status='ARCHIVED' AND archived_by IS NOT NULL AND archived_by<>created_by AND archived_at IS NOT NULL AND length(trim(archive_reason)) BETWEEN 3 AND 1000))
);
CREATE INDEX crm_material_evidence_case ON crm_material_evidence(case_id,created_at DESC,id);
CREATE FUNCTION guard_material_evidence() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE actor integer;
BEGIN
 actor:=nullif(current_setting('mehta.actor_id',true),'')::integer;
 IF TG_OP IN ('DELETE','TRUNCATE') OR actor IS NULL OR current_setting('mehta.material_write',true) IS DISTINCT FROM 'authorized' OR length(trim(coalesce(current_setting('mehta.audit_reason',true),'')))<3 THEN RAISE EXCEPTION 'Use the audited support evidence workflow'; END IF;
 IF TG_OP='INSERT' THEN
  IF NEW.created_by<>actor OR NEW.status<>'ACTIVE' OR NEW.version<>1 THEN RAISE EXCEPTION 'Evidence must start with its real uploader'; END IF;
  IF NEW.event_id IS NOT NULL AND NOT EXISTS(SELECT 1 FROM crm_material_events WHERE id=NEW.event_id AND case_id=NEW.case_id) THEN RAISE EXCEPTION 'Evidence event must belong to its material case'; END IF;
 ELSE
  IF OLD.status<>'ACTIVE' OR NEW.status<>'ARCHIVED' OR NEW.version<>OLD.version+1 OR NEW.archived_by<>actor OR NEW.archived_by=NEW.created_by OR NEW.archive_reason IS DISTINCT FROM current_setting('mehta.audit_reason',true)
   OR (NEW.id,NEW.case_id,NEW.event_id,NEW.request_key,NEW.request_hash,NEW.kind,NEW.name,NEW.mime,NEW.bytes,NEW.size,NEW.sha256,NEW.created_by,NEW.created_at)
      IS DISTINCT FROM (OLD.id,OLD.case_id,OLD.event_id,OLD.request_key,OLD.request_hash,OLD.kind,OLD.name,OLD.mime,OLD.bytes,OLD.size,OLD.sha256,OLD.created_by,OLD.created_at) THEN RAISE EXCEPTION 'Retain immutable evidence and obtain independent archival review'; END IF;
 END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER crm_material_evidence_write BEFORE INSERT OR UPDATE OR DELETE ON crm_material_evidence FOR EACH ROW EXECUTE FUNCTION guard_material_evidence();
CREATE TRIGGER crm_material_evidence_no_truncate BEFORE TRUNCATE ON crm_material_evidence FOR EACH STATEMENT EXECUTE FUNCTION guard_material_evidence();
