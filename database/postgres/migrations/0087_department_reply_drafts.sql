-- Reply linkage is additive; existing drafts, approvals and send attempts remain authoritative.
CREATE TABLE outbound_reply_contexts (
 draft_id uuid PRIMARY KEY REFERENCES email_drafts(id),
 company_id uuid NOT NULL REFERENCES tally_companies(id),
 department text NOT NULL CHECK(department IN ('SALES','OPERATIONS','ACCOUNTS','CUSTOMER_SUPPORT')),
 intake_id uuid NOT NULL,
 phase text NOT NULL CHECK(phase IN ('ACKNOWLEDGEMENT','RESPONSE')),
 source_version integer NOT NULL CHECK(source_version>0),
 source_mailbox text NOT NULL,
 source_message_id text,
 source_href text NOT NULL,
 created_by integer NOT NULL REFERENCES users(id),
 created_at timestamptz NOT NULL DEFAULT now(),
 UNIQUE(company_id,department,intake_id,phase)
);
CREATE INDEX outbound_reply_contexts_source_idx ON outbound_reply_contexts(department,intake_id);
CREATE TABLE outbound_reply_proposals (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
 company_id uuid NOT NULL REFERENCES tally_companies(id),
 department text NOT NULL CHECK(department IN ('SALES','OPERATIONS','ACCOUNTS','CUSTOMER_SUPPORT')),
 email_message_id uuid NOT NULL REFERENCES email_messages(id),
 phase text NOT NULL CHECK(phase IN ('ACKNOWLEDGEMENT','RESPONSE')),
 body_text text NOT NULL CHECK(length(body_text) BETWEEN 1 AND 50000),
 content_hash char(64) NOT NULL,
 draft_id uuid REFERENCES email_drafts(id),
 created_by integer NOT NULL REFERENCES users(id),
 created_at timestamptz NOT NULL DEFAULT now(),
 UNIQUE(company_id,department,email_message_id,phase)
);
CREATE TABLE outbound_recipient_exclusions (
 address citext PRIMARY KEY,
 reason text NOT NULL,
 is_bank boolean NOT NULL DEFAULT true,
 active boolean NOT NULL DEFAULT true,
 created_by integer NOT NULL REFERENCES users(id),
 updated_by integer REFERENCES users(id),
 updated_at timestamptz NOT NULL DEFAULT now(),
 created_at timestamptz NOT NULL DEFAULT now()
);
INSERT INTO workflow_definitions(workflow_key,name,description,status) VALUES
 ('sales_reply','Sales reply drafts','Sales responses require source verification and exact-text approval.','DRAFT'),
 ('operations_reply','Operations reply drafts','Order, stock and procurement responses require source verification and approval.','DRAFT'),
 ('accounts_reply','Accounts reply drafts','Financial messages remain drafts; email claims never confirm payment.','DRAFT'),
 ('support_reply','Customer Support reply drafts','Product, complaint and warranty responses require employee approval.','DRAFT')
ON CONFLICT DO NOTHING;
INSERT INTO automation_switches(workflow_key) SELECT workflow_key FROM workflow_definitions
 WHERE workflow_key IN ('sales_reply','operations_reply','accounts_reply','support_reply') ON CONFLICT DO NOTHING;
