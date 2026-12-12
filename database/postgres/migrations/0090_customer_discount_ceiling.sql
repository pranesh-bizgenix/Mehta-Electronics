-- Reuse the existing customer controls and version/audit flow. Existing
-- customers and pricing strategies remain unchanged until explicitly set up.
ALTER TABLE crm_customer_controls ADD COLUMN max_discount numeric(9,6)
 CHECK(max_discount BETWEEN 0 AND 100);
COMMENT ON COLUMN crm_customer_controls.max_discount IS
 'Admin-configured percentage ceiling for an explicitly selected CUSTOMER_DISCOUNT pricing strategy; NULL means not configured.';
INSERT INTO audit_logs(entity,record_id,action,reason,new_value)
 VALUES('SCHEMA_MIGRATION','0090_customer_discount_ceiling','MIGRATION',
 'Optional customer discount ceiling; no customer values, price levels or category thresholds seeded',
 '{"existingPricingUnchanged":true,"defaultsConfigured":false}');
