-- Additive-only reverse join indexes for Richer bounded full-lineage queries (TRADA-56).
-- 1. Guarantee executions reverse lookup by Pacta fulfillment line / vehicle group (idempotent guard for 0041).
CREATE INDEX IF NOT EXISTS "idx_executions_pacta_line" ON "executions" USING btree ("pacta_fulfillment_line_id");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "idx_executions_pacta_vehicle_group" ON "executions" USING btree ("pacta_vehicle_group_id");
--> statement-breakpoint
-- 2. Guarantee contract_amount_items reverse lookup by execution_id (idempotent guard for 0023).
CREATE INDEX IF NOT EXISTS "idx_contract_amount_items_execution" ON "contract_amount_items" USING btree ("execution_id");
--> statement-breakpoint
-- 3. Reverse lookup from any canonical source (execution/cost/amount_item) to all statement lines (including reopened history).
CREATE INDEX IF NOT EXISTS "idx_ar_ap_statement_lines_source" ON "ar_ap_statement_lines" USING btree ("source_type", "source_id");
--> statement-breakpoint
-- 4. Reverse lookup from statement to active invoice allocations.
CREATE INDEX IF NOT EXISTS "idx_ar_ap_invoice_allocations_statement" ON "ar_ap_invoice_allocations" USING btree ("statement_id", "is_active");
--> statement-breakpoint
-- 5. Reverse lookup from original blue invoice to red-credit invoices.
CREATE INDEX IF NOT EXISTS "idx_ar_ap_invoices_original_invoice" ON "ar_ap_invoices" USING btree ("original_invoice_id");
--> statement-breakpoint
-- 6. Reverse lookup from statement to direct statement payment allocations.
CREATE INDEX IF NOT EXISTS "idx_ar_ap_payment_allocations_statement" ON "ar_ap_payment_allocations" USING btree ("statement_id", "is_active");
