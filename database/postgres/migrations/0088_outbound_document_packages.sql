-- Bind existing outbound drafts to verified business events and exact PDF bytes.
-- No role grants, automation switches, or existing commercial tables are changed.
CREATE TABLE outbound_document_contexts (
 draft_id uuid PRIMARY KEY REFERENCES email_drafts(id),
 event_key text NOT NULL UNIQUE,
 purpose text NOT NULL,
 department text NOT NULL CHECK (department IN ('SALES','OPERATIONS','ACCOUNTS','CUSTOMER_SUPPORT')),
 source_id text NOT NULL,
 source_fingerprint text NOT NULL CHECK (source_fingerprint ~ '^[a-f0-9]{64}$'),
 package_fingerprint text NOT NULL CHECK (package_fingerprint ~ '^[a-f0-9]{64}$'),
 source_href text NOT NULL,
 generation_status text NOT NULL,
 origin jsonb,
 created_by integer NOT NULL REFERENCES users(id),
 created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE outbound_draft_attachments (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
 draft_id uuid NOT NULL REFERENCES email_drafts(id),
 position smallint NOT NULL CHECK (position BETWEEN 0 AND 7),
 filename text NOT NULL CHECK (length(filename) BETWEEN 5 AND 184),
 sha256 text NOT NULL CHECK (sha256 ~ '^[a-f0-9]{64}$'),
 finance_only boolean NOT NULL DEFAULT false,
 bytes bytea NOT NULL CHECK (octet_length(bytes) BETWEEN 5 AND 12582912),
 created_at timestamptz NOT NULL DEFAULT now(),
 UNIQUE(draft_id,position), UNIQUE(draft_id,filename)
);
CREATE INDEX outbound_document_department_idx ON outbound_document_contexts(department,created_at DESC);
