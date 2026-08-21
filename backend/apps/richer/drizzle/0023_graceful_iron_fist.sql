CREATE TABLE "contract_amount_items" (
	"id" text PRIMARY KEY NOT NULL,
	"contract_id" text NOT NULL,
	"legal_event_id" text,
	"execution_id" text,
	"settlement_period_id" text,
	"amount_type" text NOT NULL,
	"financial_effect" text NOT NULL,
	"amount" numeric(18, 2) NOT NULL,
	"currency" text NOT NULL,
	"occurred_on" date NOT NULL,
	"expected_payment_date" date,
	"status" text DEFAULT 'expected' NOT NULL,
	"reason" text NOT NULL,
	"notes" text DEFAULT '' NOT NULL,
	"evidence_document_id" text,
	"created_by_auth_user_id" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "chk_contract_amount_items_type" CHECK ("contract_amount_items"."amount_type" in ('compensation', 'penalty', 'price_difference', 'discount_refund', 'termination_compensation', 'rescission_compensation', 'other')),
	CONSTRAINT "chk_contract_amount_items_effect" CHECK ("contract_amount_items"."financial_effect" in ('increase_receivable', 'decrease_receivable', 'increase_payable', 'decrease_payable')),
	CONSTRAINT "chk_contract_amount_items_amount" CHECK ("contract_amount_items"."amount" > 0),
	CONSTRAINT "chk_contract_amount_items_currency" CHECK ("contract_amount_items"."currency" in ('CNY', 'USD', 'HKD', 'EUR')),
	CONSTRAINT "chk_contract_amount_items_status" CHECK ("contract_amount_items"."status" in ('expected', 'confirmed', 'received', 'paid'))
);
--> statement-breakpoint
CREATE TABLE "contract_legal_events" (
	"id" text PRIMARY KEY NOT NULL,
	"contract_id" text NOT NULL,
	"event_type" text NOT NULL,
	"last_executable_date" date NOT NULL,
	"reason" text NOT NULL,
	"evidence_document_id" text NOT NULL,
	"created_by_auth_user_id" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "chk_contract_legal_events_type" CHECK ("contract_legal_events"."event_type" in ('termination', 'rescission'))
);
--> statement-breakpoint
CREATE TABLE "execution_bases" (
	"id" text PRIMARY KEY NOT NULL,
	"contract_id" text NOT NULL,
	"basis_number" text NOT NULL,
	"source_type" text NOT NULL,
	"source_document_id" text NOT NULL,
	"contract_revision_id" text NOT NULL,
	"purpose" text DEFAULT 'independent' NOT NULL,
	"target_basis_id" text,
	"entry_status" text DEFAULT 'draft' NOT NULL,
	"quantity" numeric(18, 3),
	"quantity_unit" text,
	"valid_from" date,
	"valid_to" date,
	"created_by_auth_user_id" text NOT NULL,
	"completed_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "chk_execution_bases_source_type" CHECK ("execution_bases"."source_type" in ('contract', 'quotation', 'addendum', 'confirmed_order')),
	CONSTRAINT "chk_execution_bases_purpose" CHECK ("execution_bases"."purpose" in ('independent', 'price_change')),
	CONSTRAINT "chk_execution_bases_entry_status" CHECK ("execution_bases"."entry_status" in ('draft', 'completed', 'applied')),
	CONSTRAINT "chk_execution_bases_quantity" CHECK ("execution_bases"."quantity" is null or "execution_bases"."quantity" > 0),
	CONSTRAINT "chk_execution_bases_dates" CHECK ("execution_bases"."valid_from" is null or "execution_bases"."valid_to" is null or "execution_bases"."valid_to" >= "execution_bases"."valid_from")
);
--> statement-breakpoint
CREATE TABLE "price_intervals" (
	"id" text PRIMARY KEY NOT NULL,
	"basis_id" text NOT NULL,
	"origin_draft_basis_id" text,
	"contract_revision_id" text NOT NULL,
	"source_document_id" text NOT NULL,
	"start_date" date,
	"end_date" date,
	"currency" text,
	"pricing_mode" text DEFAULT 'unit_price' NOT NULL,
	"unit_price" numeric(18, 6),
	"total_amount" numeric(18, 2),
	"tax_basis" text,
	"tax_rate" numeric(5, 2),
	"price_basis" text,
	"payment_days" integer,
	"direct_costs" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"entry_status" text DEFAULT 'draft' NOT NULL,
	"change_reason" text DEFAULT '' NOT NULL,
	"created_by_auth_user_id" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "chk_price_intervals_dates" CHECK ("price_intervals"."start_date" is null or "price_intervals"."end_date" is null or "price_intervals"."end_date" >= "price_intervals"."start_date"),
	CONSTRAINT "chk_price_intervals_currency" CHECK ("price_intervals"."currency" is null or "price_intervals"."currency" in ('CNY', 'USD', 'HKD', 'EUR')),
	CONSTRAINT "chk_price_intervals_pricing_mode" CHECK ("price_intervals"."pricing_mode" in ('unit_price', 'total_amount')),
	CONSTRAINT "chk_price_intervals_amount" CHECK (("price_intervals"."pricing_mode" = 'unit_price' and "price_intervals"."unit_price" is not null and "price_intervals"."unit_price" >= 0 and "price_intervals"."total_amount" is null) or ("price_intervals"."pricing_mode" = 'total_amount' and "price_intervals"."total_amount" is not null and "price_intervals"."total_amount" >= 0 and "price_intervals"."unit_price" is null) or "price_intervals"."entry_status" = 'draft'),
	CONSTRAINT "chk_price_intervals_tax_basis" CHECK ("price_intervals"."tax_basis" is null or "price_intervals"."tax_basis" in ('tax_inclusive', 'tax_exclusive')),
	CONSTRAINT "chk_price_intervals_tax_rate" CHECK ("price_intervals"."tax_rate" is null or "price_intervals"."tax_rate" between 0 and 100),
	CONSTRAINT "chk_price_intervals_price_basis" CHECK ("price_intervals"."price_basis" is null or "price_intervals"."price_basis" in ('delivered', 'ex_works')),
	CONSTRAINT "chk_price_intervals_payment_days" CHECK ("price_intervals"."payment_days" is null or "price_intervals"."payment_days" between 0 and 3650),
	CONSTRAINT "chk_price_intervals_entry_status" CHECK ("price_intervals"."entry_status" in ('draft', 'completed'))
);
--> statement-breakpoint
ALTER TABLE "documents" DROP CONSTRAINT "chk_documents_kind";--> statement-breakpoint
ALTER TABLE "executions" ADD COLUMN "purchase_execution_basis_id" text;--> statement-breakpoint
ALTER TABLE "executions" ADD COLUMN "sale_execution_basis_id" text;--> statement-breakpoint
ALTER TABLE "executions" ADD COLUMN "purchase_price_interval_id" text;--> statement-breakpoint
ALTER TABLE "executions" ADD COLUMN "sale_price_interval_id" text;--> statement-breakpoint
ALTER TABLE "contract_amount_items" ADD CONSTRAINT "contract_amount_items_contract_id_legal_contracts_id_fk" FOREIGN KEY ("contract_id") REFERENCES "public"."legal_contracts"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "contract_amount_items" ADD CONSTRAINT "contract_amount_items_legal_event_id_contract_legal_events_id_fk" FOREIGN KEY ("legal_event_id") REFERENCES "public"."contract_legal_events"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "contract_amount_items" ADD CONSTRAINT "contract_amount_items_execution_id_executions_id_fk" FOREIGN KEY ("execution_id") REFERENCES "public"."executions"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "contract_amount_items" ADD CONSTRAINT "contract_amount_items_settlement_period_id_settlement_periods_id_fk" FOREIGN KEY ("settlement_period_id") REFERENCES "public"."settlement_periods"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "contract_legal_events" ADD CONSTRAINT "contract_legal_events_contract_id_legal_contracts_id_fk" FOREIGN KEY ("contract_id") REFERENCES "public"."legal_contracts"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "execution_bases" ADD CONSTRAINT "execution_bases_contract_id_legal_contracts_id_fk" FOREIGN KEY ("contract_id") REFERENCES "public"."legal_contracts"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "execution_bases" ADD CONSTRAINT "execution_bases_contract_revision_id_legal_contract_revisions_id_fk" FOREIGN KEY ("contract_revision_id") REFERENCES "public"."legal_contract_revisions"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "execution_bases" ADD CONSTRAINT "fk_execution_bases_revision_contract" FOREIGN KEY ("contract_id","contract_revision_id") REFERENCES "public"."legal_contract_revisions"("contract_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "execution_bases" ADD CONSTRAINT "fk_execution_bases_target" FOREIGN KEY ("target_basis_id") REFERENCES "public"."execution_bases"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "price_intervals" ADD CONSTRAINT "price_intervals_basis_id_execution_bases_id_fk" FOREIGN KEY ("basis_id") REFERENCES "public"."execution_bases"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "price_intervals" ADD CONSTRAINT "price_intervals_origin_draft_basis_id_execution_bases_id_fk" FOREIGN KEY ("origin_draft_basis_id") REFERENCES "public"."execution_bases"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "price_intervals" ADD CONSTRAINT "price_intervals_contract_revision_id_legal_contract_revisions_id_fk" FOREIGN KEY ("contract_revision_id") REFERENCES "public"."legal_contract_revisions"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "idx_contract_amount_items_contract" ON "contract_amount_items" USING btree ("contract_id");--> statement-breakpoint
CREATE INDEX "idx_contract_amount_items_legal_event" ON "contract_amount_items" USING btree ("legal_event_id");--> statement-breakpoint
CREATE INDEX "idx_contract_amount_items_execution" ON "contract_amount_items" USING btree ("execution_id");--> statement-breakpoint
CREATE INDEX "idx_contract_amount_items_settlement" ON "contract_amount_items" USING btree ("settlement_period_id");--> statement-breakpoint
CREATE INDEX "idx_contract_legal_events_contract" ON "contract_legal_events" USING btree ("contract_id");--> statement-breakpoint
CREATE UNIQUE INDEX "uq_execution_bases_contract_number" ON "execution_bases" USING btree ("contract_id","basis_number");--> statement-breakpoint
CREATE INDEX "idx_execution_bases_contract" ON "execution_bases" USING btree ("contract_id");--> statement-breakpoint
CREATE INDEX "idx_execution_bases_revision" ON "execution_bases" USING btree ("contract_revision_id");--> statement-breakpoint
CREATE INDEX "idx_execution_bases_target" ON "execution_bases" USING btree ("target_basis_id");--> statement-breakpoint
CREATE INDEX "idx_price_intervals_basis" ON "price_intervals" USING btree ("basis_id");--> statement-breakpoint
CREATE INDEX "idx_price_intervals_revision" ON "price_intervals" USING btree ("contract_revision_id");--> statement-breakpoint
CREATE INDEX "idx_price_intervals_origin_draft" ON "price_intervals" USING btree ("origin_draft_basis_id");--> statement-breakpoint
ALTER TABLE "executions" ADD CONSTRAINT "executions_purchase_execution_basis_id_execution_bases_id_fk" FOREIGN KEY ("purchase_execution_basis_id") REFERENCES "public"."execution_bases"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "executions" ADD CONSTRAINT "executions_sale_execution_basis_id_execution_bases_id_fk" FOREIGN KEY ("sale_execution_basis_id") REFERENCES "public"."execution_bases"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "executions" ADD CONSTRAINT "executions_purchase_price_interval_id_price_intervals_id_fk" FOREIGN KEY ("purchase_price_interval_id") REFERENCES "public"."price_intervals"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "executions" ADD CONSTRAINT "executions_sale_price_interval_id_price_intervals_id_fk" FOREIGN KEY ("sale_price_interval_id") REFERENCES "public"."price_intervals"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "idx_executions_purchase_basis" ON "executions" USING btree ("purchase_execution_basis_id");--> statement-breakpoint
CREATE INDEX "idx_executions_sale_basis" ON "executions" USING btree ("sale_execution_basis_id");--> statement-breakpoint
ALTER TABLE "documents" ADD CONSTRAINT "chk_documents_kind" CHECK ("documents"."document_kind" in ('main_contract', 'quotation', 'addendum', 'order', 'supporting', 'reconciliation_statement'));