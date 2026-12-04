CREATE SEQUENCE IF NOT EXISTS "public"."ar_ap_seq_rs";
--> statement-breakpoint
CREATE SEQUENCE IF NOT EXISTS "public"."ar_ap_seq_ri";
--> statement-breakpoint
CREATE SEQUENCE IF NOT EXISTS "public"."ar_ap_seq_rp";
--> statement-breakpoint
CREATE SEQUENCE IF NOT EXISTS "public"."ar_ap_seq_ib";
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "ar_ap_import_batches" (
	"id" text PRIMARY KEY NOT NULL,
	"code" text NOT NULL,
	"direction" text NOT NULL,
	"own_entity_id" text NOT NULL REFERENCES "own_entities"("id"),
	"currency" text NOT NULL,
	"cutoff_date" date NOT NULL,
	"file_name" text NOT NULL,
	"file_sha256" text NOT NULL,
	"status" text DEFAULT 'committed' NOT NULL,
	"summary" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"idempotency_key" text NOT NULL,
	"created_by_auth_user_id" text NOT NULL,
	"reverted_by_auth_user_id" text,
	"reverted_at" timestamp with time zone,
	"revert_reason" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "uq_ar_ap_import_batches_code" UNIQUE("code"),
	CONSTRAINT "uq_ar_ap_import_batches_idempotency" UNIQUE("idempotency_key"),
	CONSTRAINT "chk_ar_ap_import_batches_direction" CHECK ("direction" in ('receivable', 'payable')),
	CONSTRAINT "chk_ar_ap_import_batches_currency" CHECK ("currency" in ('CNY', 'USD', 'HKD', 'EUR')),
	CONSTRAINT "chk_ar_ap_import_batches_status" CHECK ("status" in ('committed', 'reverted'))
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "idx_ar_ap_import_batches_sha256" ON "ar_ap_import_batches" USING btree ("file_sha256");
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "ar_ap_statements" (
	"id" text PRIMARY KEY NOT NULL,
	"code" text NOT NULL,
	"direction" text NOT NULL,
	"own_entity_id" text NOT NULL REFERENCES "own_entities"("id"),
	"party_id" text NOT NULL REFERENCES "parties"("id"),
	"customer_title_id" text REFERENCES "customer_titles"("id"),
	"currency" text NOT NULL,
	"period_start" date NOT NULL,
	"period_end" date NOT NULL,
	"due_date" date,
	"due_date_basis" text,
	"status" text DEFAULT 'draft' NOT NULL,
	"current_revision" integer DEFAULT 0 NOT NULL,
	"confirmed_gross_amount" numeric(18, 2),
	"invoiced_amount" numeric(18, 2) DEFAULT '0' NOT NULL,
	"settled_amount" numeric(18, 2) DEFAULT '0' NOT NULL,
	"statement_document_id" text REFERENCES "documents"("id"),
	"notes" text DEFAULT '' NOT NULL,
	"created_by_auth_user_id" text NOT NULL,
	"confirmed_by_auth_user_id" text,
	"confirmed_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "uq_ar_ap_statements_code" UNIQUE("code"),
	CONSTRAINT "chk_ar_ap_statements_direction" CHECK ("direction" in ('receivable', 'payable')),
	CONSTRAINT "chk_ar_ap_statements_currency" CHECK ("currency" in ('CNY', 'USD', 'HKD', 'EUR')),
	CONSTRAINT "chk_ar_ap_statements_dates" CHECK ("period_end" >= "period_start"),
	CONSTRAINT "chk_ar_ap_statements_status" CHECK ("status" in ('draft', 'under_review', 'confirmed', 'reopened', 'voided')),
	CONSTRAINT "chk_ar_ap_statements_revision" CHECK ("current_revision" >= 0),
	CONSTRAINT "chk_ar_ap_statements_invoiced" CHECK ("invoiced_amount" >= 0),
	CONSTRAINT "chk_ar_ap_statements_settled" CHECK ("settled_amount" >= 0)
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "idx_ar_ap_statements_scope" ON "ar_ap_statements" USING btree ("direction","own_entity_id","party_id","currency","status");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "idx_ar_ap_statements_period" ON "ar_ap_statements" USING btree ("period_start","period_end");
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "ar_ap_statement_revisions" (
	"id" text PRIMARY KEY NOT NULL,
	"statement_id" text NOT NULL REFERENCES "ar_ap_statements"("id") ON DELETE CASCADE,
	"revision_number" integer NOT NULL,
	"total_confirmed_amount" numeric(18, 2) NOT NULL,
	"reason" text DEFAULT '' NOT NULL,
	"confirmed_by_auth_user_id" text NOT NULL,
	"idempotency_key" text NOT NULL,
	"confirmed_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "uq_ar_ap_statement_revisions_ver" UNIQUE("statement_id","revision_number"),
	CONSTRAINT "uq_ar_ap_statement_revisions_idem" UNIQUE("statement_id","idempotency_key"),
	CONSTRAINT "chk_ar_ap_statement_revisions_num" CHECK ("revision_number" >= 1)
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "ar_ap_statement_lines" (
	"id" text PRIMARY KEY NOT NULL,
	"statement_id" text NOT NULL REFERENCES "ar_ap_statements"("id") ON DELETE CASCADE,
	"revision_number" integer DEFAULT 0 NOT NULL,
	"is_active_head" boolean DEFAULT true NOT NULL,
	"source_type" text NOT NULL,
	"source_id" text NOT NULL,
	"legal_contract_id" text REFERENCES "legal_contracts"("id"),
	"deal_id" text REFERENCES "trade_deals"("id"),
	"settled_quantity" numeric(18, 3),
	"quantity_unit" text,
	"unit_price" numeric(18, 6),
	"system_estimated_amount" numeric(18, 2) NOT NULL,
	"adjustment_amount" numeric(18, 2) DEFAULT '0' NOT NULL,
	"adjustment_reason" text DEFAULT '' NOT NULL,
	"confirmed_line_amount" numeric(18, 2) NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "chk_ar_ap_statement_lines_source_type" CHECK ("source_type" in ('execution_sale', 'execution_purchase', 'freight_order', 'other_cost_entry', 'contract_amount_item')),
	CONSTRAINT "chk_ar_ap_statement_lines_revision" CHECK ("revision_number" >= 0)
);
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "uq_ar_ap_statement_active_source" ON "ar_ap_statement_lines" USING btree ("source_type","source_id") WHERE "is_active_head";
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "idx_ar_ap_statement_lines_statement" ON "ar_ap_statement_lines" USING btree ("statement_id","revision_number");
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "ar_ap_invoices" (
	"id" text PRIMARY KEY NOT NULL,
	"code" text NOT NULL,
	"direction" text NOT NULL,
	"invoice_nature" text DEFAULT 'normal' NOT NULL,
	"original_invoice_id" text REFERENCES "ar_ap_invoices"("id"),
	"invoice_kind" text NOT NULL,
	"invoice_code" text,
	"invoice_number" text NOT NULL,
	"domestic_unique_key" text,
	"overseas_unique_key" text,
	"issue_date" date,
	"issue_date_status" text DEFAULT 'confirmed' NOT NULL,
	"due_date" date,
	"own_entity_id" text NOT NULL REFERENCES "own_entities"("id"),
	"party_id" text NOT NULL REFERENCES "parties"("id"),
	"customer_title_id" text REFERENCES "customer_titles"("id"),
	"currency" text NOT NULL,
	"tax_exclusive_amount" numeric(18, 2),
	"tax_amount" numeric(18, 2),
	"tax_rate" numeric(5, 2),
	"total_amount" numeric(18, 2),
	"total_amount_status" text DEFAULT 'confirmed' NOT NULL,
	"imported_allocated_sum" numeric(18, 2),
	"allocated_amount" numeric(18, 2) DEFAULT '0' NOT NULL,
	"settled_amount" numeric(18, 2) DEFAULT '0' NOT NULL,
	"status" text DEFAULT 'posted' NOT NULL,
	"is_live" boolean DEFAULT true NOT NULL,
	"source_channel" text NOT NULL,
	"pacta_submission_id" text,
	"opening_batch_id" text REFERENCES "ar_ap_import_batches"("id"),
	"folio_file_id" text,
	"document_id" text REFERENCES "documents"("id"),
	"recognition_snapshot" jsonb,
	"notes" text DEFAULT '' NOT NULL,
	"idempotency_key" text NOT NULL,
	"void_reason" text,
	"voided_at" timestamp with time zone,
	"voided_by_auth_user_id" text,
	"created_by_auth_user_id" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "uq_ar_ap_invoices_code" UNIQUE("code"),
	CONSTRAINT "uq_ar_ap_invoices_idempotency" UNIQUE("idempotency_key"),
	CONSTRAINT "chk_ar_ap_invoices_direction" CHECK ("direction" in ('receivable', 'payable')),
	CONSTRAINT "chk_ar_ap_invoices_nature" CHECK ("invoice_nature" in ('normal', 'red_credit')),
	CONSTRAINT "chk_ar_ap_invoices_kind" CHECK ("invoice_kind" in ('vat_digital_special', 'vat_digital_normal', 'vat_paper_special', 'vat_paper_normal', 'overseas_commercial', 'other')),
	CONSTRAINT "chk_ar_ap_invoices_issue_date_status" CHECK ("issue_date_status" in ('confirmed', 'pending_verification')),
	CONSTRAINT "chk_ar_ap_invoices_total_amount_status" CHECK ("total_amount_status" in ('confirmed', 'pending_verification')),
	CONSTRAINT "chk_ar_ap_invoices_currency" CHECK ("currency" in ('CNY', 'USD', 'HKD', 'EUR')),
	CONSTRAINT "chk_ar_ap_invoices_status" CHECK ("status" in ('draft', 'posted', 'partially_settled', 'settled', 'voided')),
	CONSTRAINT "chk_ar_ap_invoices_source_channel" CHECK ("source_channel" in ('richer_direct', 'pacta_submission', 'erp_opening_import')),
	CONSTRAINT "chk_ar_ap_invoices_amount_sign" CHECK ("total_amount" is null or ("invoice_nature" = 'normal' and "total_amount" > 0) or ("invoice_nature" = 'red_credit' and "total_amount" < 0))
);
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "uq_ar_ap_invoices_domestic_live" ON "ar_ap_invoices" USING btree ("domestic_unique_key") WHERE "domestic_unique_key" is not null;
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "uq_ar_ap_invoices_overseas_live" ON "ar_ap_invoices" USING btree ("overseas_unique_key") WHERE "overseas_unique_key" is not null;
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "uq_ar_ap_invoices_pacta_submission" ON "ar_ap_invoices" USING btree ("pacta_submission_id") WHERE "pacta_submission_id" is not null;
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "idx_ar_ap_invoices_scope" ON "ar_ap_invoices" USING btree ("direction","own_entity_id","party_id","currency","status");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "idx_ar_ap_invoices_opening_batch" ON "ar_ap_invoices" USING btree ("opening_batch_id");
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "ar_ap_invoice_items" (
	"id" text PRIMARY KEY NOT NULL,
	"invoice_id" text NOT NULL REFERENCES "ar_ap_invoices"("id") ON DELETE CASCADE,
	"line_no" integer NOT NULL,
	"item_name" text NOT NULL,
	"specification" text,
	"unit" text,
	"quantity" numeric(18, 4),
	"unit_price" numeric(18, 6),
	"amount" numeric(18, 2),
	"tax_rate" numeric(5, 2),
	"tax_amount" numeric(18, 2),
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "idx_ar_ap_invoice_items_invoice" ON "ar_ap_invoice_items" USING btree ("invoice_id","line_no");
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "ar_ap_invoice_allocations" (
	"id" text PRIMARY KEY NOT NULL,
	"invoice_id" text NOT NULL REFERENCES "ar_ap_invoices"("id") ON DELETE CASCADE,
	"allocation_mode" text NOT NULL,
	"statement_id" text REFERENCES "ar_ap_statements"("id"),
	"statement_line_id" text REFERENCES "ar_ap_statement_lines"("id"),
	"source_type" text,
	"source_id" text,
	"legal_contract_id" text REFERENCES "legal_contracts"("id"),
	"allocated_amount" numeric(18, 2) NOT NULL,
	"is_active" boolean DEFAULT true NOT NULL,
	"superseded_by_id" text,
	"opening_batch_id" text REFERENCES "ar_ap_import_batches"("id"),
	"voided_at" timestamp with time zone,
	"created_by_auth_user_id" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "chk_ar_ap_invoice_allocations_mode" CHECK ("allocation_mode" in ('statement_line', 'direct_source', 'contract_advance')),
	CONSTRAINT "chk_ar_ap_invoice_allocations_nonzero" CHECK ("allocated_amount" <> 0)
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "idx_ar_ap_invoice_allocations_invoice" ON "ar_ap_invoice_allocations" USING btree ("invoice_id","is_active");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "idx_ar_ap_invoice_allocations_source" ON "ar_ap_invoice_allocations" USING btree ("source_type","source_id","is_active");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "idx_ar_ap_invoice_allocations_contract" ON "ar_ap_invoice_allocations" USING btree ("legal_contract_id","is_active");
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "ar_ap_payments" (
	"id" text PRIMARY KEY NOT NULL,
	"code" text NOT NULL,
	"direction" text NOT NULL,
	"payment_kind" text DEFAULT 'regular' NOT NULL,
	"original_payment_id" text REFERENCES "ar_ap_payments"("id"),
	"payment_date" date NOT NULL,
	"own_entity_id" text NOT NULL REFERENCES "own_entities"("id"),
	"party_id" text NOT NULL REFERENCES "parties"("id"),
	"currency" text NOT NULL,
	"total_amount" numeric(18, 2) NOT NULL,
	"allocated_amount" numeric(18, 2) DEFAULT '0' NOT NULL,
	"refunded_amount" numeric(18, 2) DEFAULT '0' NOT NULL,
	"prelinked_contract_id" text REFERENCES "legal_contracts"("id"),
	"payment_method" text DEFAULT 'bank_transfer' NOT NULL,
	"bank_reference" text DEFAULT '' NOT NULL,
	"folio_file_id" text,
	"status" text DEFAULT 'unallocated' NOT NULL,
	"source_channel" text DEFAULT 'manual' NOT NULL,
	"opening_batch_id" text REFERENCES "ar_ap_import_batches"("id"),
	"notes" text DEFAULT '' NOT NULL,
	"idempotency_key" text NOT NULL,
	"void_reason" text,
	"voided_at" timestamp with time zone,
	"voided_by_auth_user_id" text,
	"created_by_auth_user_id" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "uq_ar_ap_payments_code" UNIQUE("code"),
	CONSTRAINT "uq_ar_ap_payments_idempotency" UNIQUE("idempotency_key"),
	CONSTRAINT "chk_ar_ap_payments_direction" CHECK ("direction" in ('receivable', 'payable')),
	CONSTRAINT "chk_ar_ap_payments_kind" CHECK ("payment_kind" in ('regular', 'advance', 'refund')),
	CONSTRAINT "chk_ar_ap_payments_currency" CHECK ("currency" in ('CNY', 'USD', 'HKD', 'EUR')),
	CONSTRAINT "chk_ar_ap_payments_total" CHECK ("total_amount" > 0),
	CONSTRAINT "chk_ar_ap_payments_allocated" CHECK ("allocated_amount" >= 0 and "allocated_amount" <= "total_amount"),
	CONSTRAINT "chk_ar_ap_payments_refunded" CHECK ("refunded_amount" >= 0 and "refunded_amount" <= "total_amount"),
	CONSTRAINT "chk_ar_ap_payments_method" CHECK ("payment_method" in ('bank_transfer', 'acceptance_bill', 'offset', 'cash', 'other')),
	CONSTRAINT "chk_ar_ap_payments_status" CHECK ("status" in ('unallocated', 'partially_allocated', 'allocated', 'voided')),
	CONSTRAINT "chk_ar_ap_payments_source_channel" CHECK ("source_channel" in ('manual', 'erp_opening_import'))
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "idx_ar_ap_payments_scope" ON "ar_ap_payments" USING btree ("direction","own_entity_id","party_id","currency","status");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "idx_ar_ap_payments_opening_batch" ON "ar_ap_payments" USING btree ("opening_batch_id");
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "ar_ap_payment_allocations" (
	"id" text PRIMARY KEY NOT NULL,
	"payment_id" text NOT NULL REFERENCES "ar_ap_payments"("id") ON DELETE CASCADE,
	"target_kind" text NOT NULL,
	"entry_kind" text DEFAULT 'settlement' NOT NULL,
	"invoice_id" text REFERENCES "ar_ap_invoices"("id"),
	"statement_id" text REFERENCES "ar_ap_statements"("id"),
	"source_type" text,
	"source_id" text,
	"target_payment_id" text REFERENCES "ar_ap_payments"("id"),
	"target_allocation_id" text REFERENCES "ar_ap_payment_allocations"("id"),
	"transferred_to_allocation_id" text,
	"explicit_source_breakdown" jsonb,
	"opening_settlement_status" text DEFAULT 'confirmed' NOT NULL,
	"allocated_amount" numeric(18, 2) NOT NULL,
	"effective_date" date NOT NULL,
	"is_active" boolean DEFAULT true NOT NULL,
	"opening_batch_id" text REFERENCES "ar_ap_import_batches"("id"),
	"void_reason" text,
	"voided_at" timestamp with time zone,
	"voided_by_auth_user_id" text,
	"reverse_effective_date" date,
	"allocated_by_auth_user_id" text NOT NULL,
	"allocated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "chk_ar_ap_payment_allocations_target_kind" CHECK ("target_kind" in ('invoice', 'statement_direct', 'source_direct', 'payment_refund')),
	CONSTRAINT "chk_ar_ap_payment_allocations_entry_kind" CHECK ("entry_kind" in ('settlement', 'advance_offset', 'direct_transfer', 'refund_offset')),
	CONSTRAINT "chk_ar_ap_payment_allocations_opening_status" CHECK ("opening_settlement_status" in ('confirmed', 'pending_verification')),
	CONSTRAINT "chk_ar_ap_payment_allocations_amount" CHECK ("allocated_amount" > 0)
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "idx_ar_ap_payment_allocations_payment" ON "ar_ap_payment_allocations" USING btree ("payment_id","is_active");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "idx_ar_ap_payment_allocations_invoice" ON "ar_ap_payment_allocations" USING btree ("invoice_id","is_active");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "idx_ar_ap_payment_allocations_source" ON "ar_ap_payment_allocations" USING btree ("source_type","source_id","is_active");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "idx_ar_ap_payment_allocations_target_alloc" ON "ar_ap_payment_allocations" USING btree ("target_allocation_id","is_active");
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "ar_ap_import_row_identities" (
	"id" text PRIMARY KEY NOT NULL,
	"batch_id" text NOT NULL REFERENCES "ar_ap_import_batches"("id") ON DELETE CASCADE,
	"identity_key" text NOT NULL,
	"erp_doc_no" text NOT NULL,
	"line_key" text NOT NULL,
	"invoice_number" text,
	"source_type" text NOT NULL,
	"source_id" text NOT NULL,
	"is_active" boolean DEFAULT true NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "uq_ar_ap_import_row_identities_active" ON "ar_ap_import_row_identities" USING btree ("identity_key") WHERE "is_active";
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "idx_ar_ap_import_row_identities_batch" ON "ar_ap_import_row_identities" USING btree ("batch_id");
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "ar_ap_idempotency_keys" (
	"scope" text NOT NULL,
	"idempotency_key" text NOT NULL,
	"actor_auth_user_id" text NOT NULL,
	"request_fingerprint" text NOT NULL,
	"response_json" jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "pk_ar_ap_idempotency_keys" PRIMARY KEY("scope","idempotency_key")
);
