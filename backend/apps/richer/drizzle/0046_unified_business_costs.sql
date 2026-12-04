CREATE SEQUENCE IF NOT EXISTS "public"."pacta_seq_bc";
--> statement-breakpoint
ALTER TABLE "other_cost_items" ADD COLUMN IF NOT EXISTS "code" text;
--> statement-breakpoint
ALTER TABLE "other_cost_items" ADD COLUMN IF NOT EXISTS "reference_no" text DEFAULT '' NOT NULL;
--> statement-breakpoint
ALTER TABLE "other_cost_items" ADD COLUMN IF NOT EXISTS "allocation_scope" text DEFAULT 'contract_only' NOT NULL;
--> statement-breakpoint
ALTER TABLE "other_cost_items" ADD COLUMN IF NOT EXISTS "allocation_basis" text;
--> statement-breakpoint
ALTER TABLE "other_cost_items" ADD COLUMN IF NOT EXISTS "borne_by" text DEFAULT 'company' NOT NULL;
--> statement-breakpoint
ALTER TABLE "other_cost_items" ADD COLUMN IF NOT EXISTS "own_entity_id" text REFERENCES "own_entities"("id");
--> statement-breakpoint
ALTER TABLE "other_cost_items" ADD COLUMN IF NOT EXISTS "payee_party_id" text REFERENCES "parties"("id");
--> statement-breakpoint
ALTER TABLE "other_cost_items" ADD COLUMN IF NOT EXISTS "gross_amount" numeric(18, 2);
--> statement-breakpoint
ALTER TABLE "other_cost_items" ADD COLUMN IF NOT EXISTS "external_shared_tonnage" numeric(12, 3);
--> statement-breakpoint
ALTER TABLE "other_cost_items" ADD COLUMN IF NOT EXISTS "external_shared_amount" numeric(18, 2);
--> statement-breakpoint
ALTER TABLE "other_cost_items" ADD COLUMN IF NOT EXISTS "external_tonnage_note" text;
--> statement-breakpoint
ALTER TABLE "other_cost_items" ADD COLUMN IF NOT EXISTS "legacy_freight_order_id" text;
--> statement-breakpoint
ALTER TABLE "other_cost_items" ADD COLUMN IF NOT EXISTS "legacy_vehicle_group_id" text;
--> statement-breakpoint
ALTER TABLE "other_cost_items" ADD COLUMN IF NOT EXISTS "deleted_at" timestamp with time zone;
--> statement-breakpoint
ALTER TABLE "other_cost_items" ADD COLUMN IF NOT EXISTS "deleted_by_auth_user_id" text;
--> statement-breakpoint
ALTER TABLE "other_cost_items" ADD COLUMN IF NOT EXISTS "deleted_reason" text;
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "uq_other_cost_items_code" ON "other_cost_items" USING btree ("code") WHERE "code" IS NOT NULL;
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "uq_other_cost_items_legacy_freight" ON "other_cost_items" USING btree ("legacy_freight_order_id") WHERE "legacy_freight_order_id" IS NOT NULL;
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "idx_other_cost_items_payee" ON "other_cost_items" USING btree ("payee_party_id");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "idx_other_cost_items_own_entity" ON "other_cost_items" USING btree ("own_entity_id");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "idx_other_cost_items_legacy_vg" ON "other_cost_items" USING btree ("legacy_vehicle_group_id");
--> statement-breakpoint
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'chk_other_cost_items_allocation_scope') THEN
    ALTER TABLE "other_cost_items" ADD CONSTRAINT "chk_other_cost_items_allocation_scope"
      CHECK ("allocation_scope" IN ('contract_only', 'order_allocated'));
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'chk_other_cost_items_allocation_basis') THEN
    ALTER TABLE "other_cost_items" ADD CONSTRAINT "chk_other_cost_items_allocation_basis"
      CHECK ("allocation_basis" IS NULL OR "allocation_basis" IN ('auto_tonnage', 'received_tonnage', 'dispatched_tonnage', 'manual_override', 'quantity'));
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'chk_other_cost_items_borne_by') THEN
    ALTER TABLE "other_cost_items" ADD CONSTRAINT "chk_other_cost_items_borne_by"
      CHECK ("borne_by" IN ('company', 'supplier', 'customer'));
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'chk_other_cost_items_gross_amount') THEN
    ALTER TABLE "other_cost_items" ADD CONSTRAINT "chk_other_cost_items_gross_amount"
      CHECK ("gross_amount" IS NULL OR "gross_amount" >= 0);
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'chk_other_cost_items_ext_tonnage') THEN
    ALTER TABLE "other_cost_items" ADD CONSTRAINT "chk_other_cost_items_ext_tonnage"
      CHECK ("external_shared_tonnage" IS NULL OR "external_shared_tonnage" >= 0);
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'chk_other_cost_items_ext_amount') THEN
    ALTER TABLE "other_cost_items" ADD CONSTRAINT "chk_other_cost_items_ext_amount"
      CHECK ("external_shared_amount" IS NULL OR "external_shared_amount" >= 0);
  END IF;
END $$;
--> statement-breakpoint
ALTER TABLE "other_cost_entries" ADD COLUMN IF NOT EXISTS "source_statement_id" text REFERENCES "ar_ap_statements"("id");
--> statement-breakpoint
ALTER TABLE "other_cost_entries" ADD COLUMN IF NOT EXISTS "source_statement_revision" integer;
--> statement-breakpoint
ALTER TABLE "other_cost_entries" ADD COLUMN IF NOT EXISTS "reversal_of_entry_id" text REFERENCES "other_cost_entries"("id");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "idx_other_cost_entries_statement" ON "other_cost_entries" USING btree ("source_statement_id", "source_statement_revision");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "idx_other_cost_entries_reversal" ON "other_cost_entries" USING btree ("reversal_of_entry_id");
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "other_cost_order_allocations" (
	"id" text PRIMARY KEY NOT NULL,
	"cost_item_id" text NOT NULL REFERENCES "other_cost_items"("id") ON DELETE CASCADE,
	"dispatch_batch_id" text,
	"fulfillment_line_id" text,
	"legacy_execution_id" text REFERENCES "executions"("id"),
	"weight_ton" numeric(18, 4),
	"weight_source" text DEFAULT 'received_tonnage' NOT NULL,
	"allocated_amount" numeric(18, 2) NOT NULL,
	"is_manual_override" boolean DEFAULT false NOT NULL,
	"effective_month" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "chk_other_cost_order_alloc_target" CHECK ("fulfillment_line_id" IS NOT NULL OR "legacy_execution_id" IS NOT NULL),
	CONSTRAINT "chk_other_cost_order_alloc_weight_src" CHECK ("weight_source" IN ('received_tonnage', 'dispatched_tonnage', 'ordered_tonnage', 'manual', 'legacy_quantity')),
	CONSTRAINT "chk_other_cost_order_alloc_amount" CHECK ("allocated_amount" >= 0)
);
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "uq_other_cost_order_alloc_line" ON "other_cost_order_allocations" USING btree ("cost_item_id", "fulfillment_line_id") WHERE "fulfillment_line_id" IS NOT NULL;
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "uq_other_cost_order_alloc_exec" ON "other_cost_order_allocations" USING btree ("cost_item_id", "legacy_execution_id") WHERE "legacy_execution_id" IS NOT NULL;
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "idx_other_cost_order_alloc_cost" ON "other_cost_order_allocations" USING btree ("cost_item_id");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "idx_other_cost_order_alloc_batch" ON "other_cost_order_allocations" USING btree ("dispatch_batch_id");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "idx_other_cost_order_alloc_line" ON "other_cost_order_allocations" USING btree ("fulfillment_line_id");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "idx_other_cost_order_alloc_exec" ON "other_cost_order_allocations" USING btree ("legacy_execution_id");
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "other_cost_allocation_ledger" (
	"id" text PRIMARY KEY NOT NULL,
	"cost_item_id" text NOT NULL REFERENCES "other_cost_items"("id") ON DELETE CASCADE,
	"target_key" text NOT NULL,
	"dispatch_batch_id" text,
	"fulfillment_line_id" text,
	"execution_id" text REFERENCES "executions"("id"),
	"deal_id" text REFERENCES "trade_deals"("id"),
	"currency" text NOT NULL,
	"effective_month" text NOT NULL,
	"delta_amount" numeric(18, 2) NOT NULL,
	"entry_kind" text NOT NULL,
	"source_entry_id" text REFERENCES "other_cost_entries"("id"),
	"source_statement_id" text REFERENCES "ar_ap_statements"("id"),
	"source_statement_revision" integer,
	"idempotency_key" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "chk_other_cost_alloc_ledger_currency" CHECK ("currency" IN ('CNY', 'USD', 'HKD', 'EUR')),
	CONSTRAINT "chk_other_cost_alloc_ledger_kind" CHECK ("entry_kind" IN ('initial', 'reallocation', 'reconcile_delta', 'reopen_reversal', 'void_reversal', 'migration'))
);
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "uq_other_cost_alloc_ledger_idem" ON "other_cost_allocation_ledger" USING btree ("cost_item_id", "idempotency_key", "target_key", "effective_month");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "idx_other_cost_alloc_ledger_cost" ON "other_cost_allocation_ledger" USING btree ("cost_item_id", "effective_month");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "idx_other_cost_alloc_ledger_exec_month" ON "other_cost_allocation_ledger" USING btree ("execution_id", "currency", "effective_month");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "idx_other_cost_alloc_ledger_line_month" ON "other_cost_allocation_ledger" USING btree ("fulfillment_line_id", "currency", "effective_month");
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "other_cost_contracts" (
	"cost_item_id" text NOT NULL REFERENCES "other_cost_items"("id") ON DELETE CASCADE,
	"legal_contract_id" text NOT NULL REFERENCES "legal_contracts"("id"),
	"folio_contract_id" text,
	"source_role" text DEFAULT 'derived_from_order' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "pk_other_cost_contracts" PRIMARY KEY ("cost_item_id", "legal_contract_id"),
	CONSTRAINT "chk_other_cost_contracts_role" CHECK ("source_role" IN ('explicit_contract', 'derived_from_order'))
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "idx_other_cost_contracts_legal" ON "other_cost_contracts" USING btree ("legal_contract_id");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "idx_other_cost_contracts_folio" ON "other_cost_contracts" USING btree ("folio_contract_id");
--> statement-breakpoint
ALTER TABLE "ar_ap_statement_lines" ADD COLUMN IF NOT EXISTS "canonical_source_key" text;
--> statement-breakpoint
UPDATE "ar_ap_statement_lines"
SET "canonical_source_key" = "source_type" || ':' || "source_id"
WHERE "canonical_source_key" IS NULL;
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "uq_ar_ap_statement_active_canonical_source" ON "ar_ap_statement_lines" USING btree ("canonical_source_key") WHERE "is_active_head" AND "canonical_source_key" IS NOT NULL;
--> statement-breakpoint
ALTER TABLE "ar_ap_statement_lines" DROP CONSTRAINT IF EXISTS "chk_ar_ap_statement_lines_source_type";
--> statement-breakpoint
ALTER TABLE "ar_ap_statement_lines" ADD CONSTRAINT "chk_ar_ap_statement_lines_source_type" CHECK ("source_type" IN ('execution_sale', 'execution_purchase', 'freight_order', 'other_cost_entry', 'other_cost_item', 'contract_amount_item'));
--> statement-breakpoint
ALTER TABLE "folio_reference_snapshots" DROP CONSTRAINT IF EXISTS "chk_folio_reference_snapshot_owner";
--> statement-breakpoint
ALTER TABLE "folio_reference_snapshots" ADD CONSTRAINT "chk_folio_reference_snapshot_owner" CHECK ("owner_type" IN ('trade_deal', 'legal_contract_revision', 'freight_order', 'other_cost_item', 'input_draft'));
--> statement-breakpoint
DO $$
BEGIN
  IF to_regclass('pacta.invoice_submission_links') IS NOT NULL THEN
    ALTER TABLE pacta.invoice_submission_links DROP CONSTRAINT IF EXISTS chk_pacta_invoice_submission_links_kind;
    ALTER TABLE pacta.invoice_submission_links DROP CONSTRAINT IF EXISTS invoice_submission_links_link_kind_check;
    ALTER TABLE pacta.invoice_submission_links ADD CONSTRAINT chk_pacta_invoice_submission_links_kind
      CHECK (link_kind IN ('dispatch_batch', 'fulfillment_line', 'vehicle_group', 'folio_contract', 'other_cost_item'));
  END IF;
  IF to_regclass('pacta.order_finance_status_projections') IS NOT NULL THEN
    ALTER TABLE pacta.order_finance_status_projections DROP CONSTRAINT IF EXISTS chk_pacta_finance_proj_target_kind;
    ALTER TABLE pacta.order_finance_status_projections DROP CONSTRAINT IF EXISTS order_finance_status_projections_target_kind_check;
    ALTER TABLE pacta.order_finance_status_projections ADD CONSTRAINT chk_pacta_finance_proj_target_kind
      CHECK (target_kind IN ('fulfillment_line', 'vehicle_group', 'other_cost_item'));
  END IF;
END $$;
