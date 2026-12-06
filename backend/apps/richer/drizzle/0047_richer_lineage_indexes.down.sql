-- Reversible DOWN migration for 0047_richer_lineage_indexes.sql.
-- Only drops indexes newly introduced in 0047; preserves pre-existing 0023/0041 indexes.
DROP INDEX IF EXISTS "idx_ar_ap_payment_allocations_statement";
--> statement-breakpoint
DROP INDEX IF EXISTS "idx_ar_ap_invoices_original_invoice";
--> statement-breakpoint
DROP INDEX IF EXISTS "idx_ar_ap_invoice_allocations_statement";
--> statement-breakpoint
DROP INDEX IF EXISTS "idx_ar_ap_statement_lines_source";
