-- Reviewed targets and contribution evidence; never payroll, ERP or stock writes.
CREATE TABLE crm_performance_records (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
 kind text NOT NULL CHECK(kind IN ('BUDGET','ATTRIBUTION','POLICY')),
 company_id uuid NOT NULL REFERENCES tally_companies(id),
 subject_key text NOT NULL CHECK(length(subject_key) BETWEEN 1 AND 200),
 source_order_id integer REFERENCES sales_orders(id),
 payload jsonb NOT NULL CHECK(jsonb_typeof(payload)='object'),
 source_hash char(64) CHECK(source_hash ~ '^[0-9a-f]{64}$'),
 source_snapshot jsonb NOT NULL DEFAULT '{}',
 request_key uuid NOT NULL UNIQUE, request_hash char(64) NOT NULL CHECK(request_hash ~ '^[0-9a-f]{64}$'),
 supersedes_id uuid REFERENCES crm_performance_records(id),
 status text NOT NULL DEFAULT 'PENDING_REVIEW' CHECK(status IN ('PENDING_REVIEW','APPROVED','REJECTED','REVOKED')),
 version integer NOT NULL DEFAULT 1 CHECK(version>0),
 reason text NOT NULL CHECK(length(trim(reason)) BETWEEN 3 AND 2000),
 created_by integer NOT NULL REFERENCES users(id), created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 reviewed_by integer REFERENCES users(id), reviewed_at timestamptz, review_reason text,
 updated_by integer NOT NULL REFERENCES users(id), updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 CHECK((kind='ATTRIBUTION' AND source_order_id IS NOT NULL AND source_hash IS NOT NULL) OR (kind<>'ATTRIBUTION' AND source_order_id IS NULL)),
 CHECK((status='PENDING_REVIEW' AND reviewed_by IS NULL AND reviewed_at IS NULL AND review_reason IS NULL) OR (status<>'PENDING_REVIEW' AND reviewed_by IS NOT NULL AND reviewed_at IS NOT NULL AND length(trim(review_reason))>=3)),
 CHECK(status<>'APPROVED' OR reviewed_by<>created_by)
);
CREATE UNIQUE INDEX crm_performance_pending ON crm_performance_records(kind,subject_key) WHERE status='PENDING_REVIEW';
CREATE UNIQUE INDEX crm_performance_approved ON crm_performance_records(kind,subject_key) WHERE status='APPROVED';
CREATE INDEX crm_performance_company ON crm_performance_records(company_id,kind,created_at DESC,id);
CREATE INDEX crm_performance_order ON crm_performance_records(source_order_id) WHERE source_order_id IS NOT NULL;
CREATE FUNCTION guard_performance_records() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE actor integer;
BEGIN
 actor:=nullif(current_setting('mehta.actor_id',true),'')::integer;
 IF TG_OP IN ('DELETE','TRUNCATE') OR actor IS NULL OR current_setting('mehta.performance_write',true) IS DISTINCT FROM 'authorized' OR length(trim(coalesce(current_setting('mehta.audit_reason',true),'')))<3 THEN RAISE EXCEPTION 'Use the audited performance planning workflow'; END IF;
 IF NEW.updated_by<>actor THEN RAISE EXCEPTION 'Record the actual actor'; END IF;
 IF TG_OP='INSERT' THEN
  IF NEW.created_by<>actor OR NEW.status<>'PENDING_REVIEW' OR NEW.version<>1 THEN RAISE EXCEPTION 'Create a new pending review'; END IF;
  IF NEW.supersedes_id IS NOT NULL AND NOT EXISTS(SELECT 1 FROM crm_performance_records p WHERE p.id=NEW.supersedes_id AND p.kind=NEW.kind AND p.subject_key=NEW.subject_key AND p.company_id=NEW.company_id AND p.status='APPROVED') THEN RAISE EXCEPTION 'A correction must refer to the currently approved record'; END IF;
 ELSE
  IF (to_jsonb(NEW)-ARRAY['status','version','reviewed_by','reviewed_at','review_reason','updated_by','updated_at']) IS DISTINCT FROM (to_jsonb(OLD)-ARRAY['status','version','reviewed_by','reviewed_at','review_reason','updated_by','updated_at']) OR NEW.version<>OLD.version+1 OR NEW.reviewed_by<>actor OR NOT ((OLD.status='PENDING_REVIEW' AND NEW.status IN ('APPROVED','REJECTED','REVOKED')) OR (OLD.status='APPROVED' AND NEW.status='REVOKED')) THEN RAISE EXCEPTION 'Preserve immutable target, formula and source evidence'; END IF;
  IF NEW.status='APPROVED' AND (NEW.created_by=actor OR EXISTS(SELECT 1 FROM jsonb_array_elements(coalesce(NEW.payload->'shares','[]')) share WHERE (share->>'staffId')::integer=actor)) THEN RAISE EXCEPTION 'Approval must be independent of the maker and beneficiaries'; END IF;
  NEW.reviewed_at:=clock_timestamp();
 END IF;
 NEW.updated_at:=clock_timestamp();RETURN NEW;
END $$;
CREATE TRIGGER crm_performance_records_guard BEFORE INSERT OR UPDATE OR DELETE ON crm_performance_records FOR EACH ROW EXECUTE FUNCTION guard_performance_records();
CREATE TRIGGER crm_performance_records_truncate BEFORE TRUNCATE ON crm_performance_records FOR EACH STATEMENT EXECUTE FUNCTION guard_performance_records();
