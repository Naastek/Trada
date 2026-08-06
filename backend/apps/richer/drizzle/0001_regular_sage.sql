CREATE TABLE "adjustments" (
	"id" text PRIMARY KEY NOT NULL,
	"period_id" text NOT NULL,
	"execution_id" text NOT NULL,
	"amount" numeric(18, 2) NOT NULL,
	"reason" text NOT NULL,
	"created_by_auth_user_id" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "categories" (
	"id" text PRIMARY KEY NOT NULL,
	"name" text NOT NULL,
	"status" text DEFAULT 'active' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "categories_name_unique" UNIQUE("name")
);
--> statement-breakpoint
CREATE TABLE "deal_leg_terms" (
	"id" text PRIMARY KEY NOT NULL,
	"terms_version_id" text NOT NULL,
	"direction" text NOT NULL,
	"party_id" text NOT NULL,
	"unit_price" numeric(18, 6) NOT NULL,
	"price_basis" text NOT NULL,
	"payment_days" integer DEFAULT 0 NOT NULL,
	CONSTRAINT "chk_deal_leg_direction" CHECK ("deal_leg_terms"."direction" in ('purchase', 'sale')),
	CONSTRAINT "chk_deal_leg_price" CHECK ("deal_leg_terms"."unit_price" >= 0),
	CONSTRAINT "chk_deal_leg_price_basis" CHECK ("deal_leg_terms"."price_basis" in ('delivered', 'ex_works')),
	CONSTRAINT "chk_deal_leg_payment_days" CHECK ("deal_leg_terms"."payment_days" between 0 and 3650)
);
--> statement-breakpoint
CREATE TABLE "deal_terms_versions" (
	"id" text PRIMARY KEY NOT NULL,
	"deal_id" text NOT NULL,
	"version" integer NOT NULL,
	"tax_basis" text NOT NULL,
	"created_by_auth_user_id" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "chk_deal_terms_tax_basis" CHECK ("deal_terms_versions"."tax_basis" in ('tax_inclusive', 'tax_exclusive'))
);
--> statement-breakpoint
CREATE TABLE "direct_costs" (
	"id" text PRIMARY KEY NOT NULL,
	"terms_version_id" text NOT NULL,
	"label" text NOT NULL,
	"amount" numeric(18, 2) NOT NULL,
	"allocation_policy" text DEFAULT 'quantity' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "chk_direct_costs_amount" CHECK ("direct_costs"."amount" >= 0),
	CONSTRAINT "chk_direct_costs_policy" CHECK ("direct_costs"."allocation_policy" = 'quantity')
);
--> statement-breakpoint
CREATE TABLE "document_links" (
	"id" text PRIMARY KEY NOT NULL,
	"document_id" text NOT NULL,
	"linked_type" text NOT NULL,
	"linked_id" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "chk_document_links_type" CHECK ("document_links"."linked_type" in ('party', 'trade_deal', 'execution', 'settlement_period'))
);
--> statement-breakpoint
CREATE TABLE "documents" (
	"id" text PRIMARY KEY NOT NULL,
	"file_name" text NOT NULL,
	"mime_type" text NOT NULL,
	"byte_size" integer NOT NULL,
	"sha256" text NOT NULL,
	"storage_key" text NOT NULL,
	"owner_auth_user_id" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "documents_storage_key_unique" UNIQUE("storage_key"),
	CONSTRAINT "chk_documents_size" CHECK ("documents"."byte_size" > 0)
);
--> statement-breakpoint
CREATE TABLE "executions" (
	"id" text PRIMARY KEY NOT NULL,
	"deal_id" text NOT NULL,
	"terms_version_id" text NOT NULL,
	"execution_date" date NOT NULL,
	"quantity" numeric(18, 3) NOT NULL,
	"reference" text DEFAULT '' NOT NULL,
	"status" text DEFAULT 'posted' NOT NULL,
	"created_by_auth_user_id" text NOT NULL,
	"idempotency_key" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "executions_idempotency_key_unique" UNIQUE("idempotency_key"),
	CONSTRAINT "chk_executions_quantity" CHECK ("executions"."quantity" > 0),
	CONSTRAINT "chk_executions_status" CHECK ("executions"."status" = 'posted')
);
--> statement-breakpoint
CREATE TABLE "freight_allocations" (
	"id" text PRIMARY KEY NOT NULL,
	"freight_order_id" text NOT NULL,
	"execution_id" text NOT NULL,
	"amount" numeric(18, 2) NOT NULL,
	"basis" text DEFAULT 'quantity' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "chk_freight_allocations_amount" CHECK ("freight_allocations"."amount" >= 0),
	CONSTRAINT "chk_freight_allocations_basis" CHECK ("freight_allocations"."basis" = 'quantity')
);
--> statement-breakpoint
CREATE TABLE "freight_orders" (
	"id" text PRIMARY KEY NOT NULL,
	"carrier_party_id" text NOT NULL,
	"reference" text NOT NULL,
	"amount" numeric(18, 2) NOT NULL,
	"borne_by" text DEFAULT 'company' NOT NULL,
	"status" text DEFAULT 'allocated' NOT NULL,
	"idempotency_key" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "freight_orders_idempotency_key_unique" UNIQUE("idempotency_key"),
	CONSTRAINT "chk_freight_orders_amount" CHECK ("freight_orders"."amount" > 0),
	CONSTRAINT "chk_freight_orders_borne_by" CHECK ("freight_orders"."borne_by" in ('company', 'supplier', 'customer'))
);
--> statement-breakpoint
CREATE TABLE "legal_contracts" (
	"id" text PRIMARY KEY NOT NULL,
	"deal_id" text NOT NULL,
	"direction" text NOT NULL,
	"party_id" text NOT NULL,
	"contract_number" text NOT NULL,
	"signed_date" date,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "chk_legal_contracts_direction" CHECK ("legal_contracts"."direction" in ('purchase', 'sale'))
);
--> statement-breakpoint
CREATE TABLE "parties" (
	"id" text PRIMARY KEY NOT NULL,
	"name" text NOT NULL,
	"tax_id" text,
	"status" text DEFAULT 'active' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "chk_parties_status" CHECK ("parties"."status" in ('active', 'inactive'))
);
--> statement-breakpoint
CREATE TABLE "party_contacts" (
	"id" text PRIMARY KEY NOT NULL,
	"party_id" text NOT NULL,
	"name" text DEFAULT '' NOT NULL,
	"phone" text DEFAULT '' NOT NULL,
	"is_primary" integer DEFAULT 1 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "party_roles" (
	"id" text PRIMARY KEY NOT NULL,
	"party_id" text NOT NULL,
	"role" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "chk_party_roles_role" CHECK ("party_roles"."role" in ('customer', 'supplier', 'carrier'))
);
--> statement-breakpoint
CREATE TABLE "profit_snapshots" (
	"id" text PRIMARY KEY NOT NULL,
	"execution_id" text NOT NULL,
	"revision" integer NOT NULL,
	"policy_version" text NOT NULL,
	"terms_version" integer NOT NULL,
	"tax_basis" text NOT NULL,
	"quantity" numeric(18, 3) NOT NULL,
	"revenue_amount" numeric(18, 2) NOT NULL,
	"purchase_cost_amount" numeric(18, 2) NOT NULL,
	"freight_cost_amount" numeric(18, 2) NOT NULL,
	"allocated_direct_cost_amount" numeric(18, 2) NOT NULL,
	"contribution_margin_amount" numeric(18, 2) NOT NULL,
	"contribution_margin_rate" numeric(12, 2) NOT NULL,
	"input_hash" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "reporting_projections" (
	"id" text PRIMARY KEY NOT NULL,
	"owner_auth_user_id" text NOT NULL,
	"projection_type" text NOT NULL,
	"payload" jsonb NOT NULL,
	"rebuilt_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "settlement_lines" (
	"id" text PRIMARY KEY NOT NULL,
	"revision_id" text NOT NULL,
	"execution_id" text NOT NULL,
	"estimated_amount" numeric(18, 2) NOT NULL,
	"confirmed_amount" numeric(18, 2) NOT NULL,
	"adjustment_amount" numeric(18, 2) DEFAULT '0' NOT NULL
);
--> statement-breakpoint
CREATE TABLE "settlement_periods" (
	"id" text PRIMARY KEY NOT NULL,
	"deal_id" text NOT NULL,
	"party_id" text NOT NULL,
	"direction" text NOT NULL,
	"period_start" date NOT NULL,
	"period_end" date NOT NULL,
	"status" text DEFAULT 'open' NOT NULL,
	"current_revision" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "chk_settlement_periods_direction" CHECK ("settlement_periods"."direction" in ('receivable', 'payable')),
	CONSTRAINT "chk_settlement_periods_dates" CHECK ("settlement_periods"."period_end" >= "settlement_periods"."period_start"),
	CONSTRAINT "chk_settlement_periods_status" CHECK ("settlement_periods"."status" in ('open', 'under_review', 'confirmed', 'reopened'))
);
--> statement-breakpoint
CREATE TABLE "settlement_revisions" (
	"id" text PRIMARY KEY NOT NULL,
	"period_id" text NOT NULL,
	"revision_number" integer NOT NULL,
	"total_confirmed_amount" numeric(18, 2) NOT NULL,
	"confirmed_by_auth_user_id" text NOT NULL,
	"idempotency_key" text NOT NULL,
	"confirmed_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "trade_deals" (
	"id" text PRIMARY KEY NOT NULL,
	"code" text NOT NULL,
	"category_id" text NOT NULL,
	"owner_auth_user_id" text NOT NULL,
	"committed_quantity" numeric(18, 3) NOT NULL,
	"execution_start_date" date NOT NULL,
	"execution_end_date" date NOT NULL,
	"currency" text DEFAULT 'CNY' NOT NULL,
	"status" text DEFAULT 'active' NOT NULL,
	"current_terms_version" integer DEFAULT 1 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "trade_deals_code_unique" UNIQUE("code"),
	CONSTRAINT "chk_trade_deals_quantity" CHECK ("trade_deals"."committed_quantity" > 0),
	CONSTRAINT "chk_trade_deals_dates" CHECK ("trade_deals"."execution_end_date" >= "trade_deals"."execution_start_date"),
	CONSTRAINT "chk_trade_deals_currency" CHECK ("trade_deals"."currency" = 'CNY'),
	CONSTRAINT "chk_trade_deals_status" CHECK ("trade_deals"."status" in ('draft', 'active', 'closed'))
);
--> statement-breakpoint
ALTER TABLE "adjustments" ADD CONSTRAINT "adjustments_period_id_settlement_periods_id_fk" FOREIGN KEY ("period_id") REFERENCES "public"."settlement_periods"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "adjustments" ADD CONSTRAINT "adjustments_execution_id_executions_id_fk" FOREIGN KEY ("execution_id") REFERENCES "public"."executions"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "deal_leg_terms" ADD CONSTRAINT "deal_leg_terms_terms_version_id_deal_terms_versions_id_fk" FOREIGN KEY ("terms_version_id") REFERENCES "public"."deal_terms_versions"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "deal_leg_terms" ADD CONSTRAINT "deal_leg_terms_party_id_parties_id_fk" FOREIGN KEY ("party_id") REFERENCES "public"."parties"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "deal_terms_versions" ADD CONSTRAINT "deal_terms_versions_deal_id_trade_deals_id_fk" FOREIGN KEY ("deal_id") REFERENCES "public"."trade_deals"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "direct_costs" ADD CONSTRAINT "direct_costs_terms_version_id_deal_terms_versions_id_fk" FOREIGN KEY ("terms_version_id") REFERENCES "public"."deal_terms_versions"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "document_links" ADD CONSTRAINT "document_links_document_id_documents_id_fk" FOREIGN KEY ("document_id") REFERENCES "public"."documents"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "executions" ADD CONSTRAINT "executions_deal_id_trade_deals_id_fk" FOREIGN KEY ("deal_id") REFERENCES "public"."trade_deals"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "executions" ADD CONSTRAINT "executions_terms_version_id_deal_terms_versions_id_fk" FOREIGN KEY ("terms_version_id") REFERENCES "public"."deal_terms_versions"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "freight_allocations" ADD CONSTRAINT "freight_allocations_freight_order_id_freight_orders_id_fk" FOREIGN KEY ("freight_order_id") REFERENCES "public"."freight_orders"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "freight_allocations" ADD CONSTRAINT "freight_allocations_execution_id_executions_id_fk" FOREIGN KEY ("execution_id") REFERENCES "public"."executions"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "freight_orders" ADD CONSTRAINT "freight_orders_carrier_party_id_parties_id_fk" FOREIGN KEY ("carrier_party_id") REFERENCES "public"."parties"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "legal_contracts" ADD CONSTRAINT "legal_contracts_deal_id_trade_deals_id_fk" FOREIGN KEY ("deal_id") REFERENCES "public"."trade_deals"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "legal_contracts" ADD CONSTRAINT "legal_contracts_party_id_parties_id_fk" FOREIGN KEY ("party_id") REFERENCES "public"."parties"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "party_contacts" ADD CONSTRAINT "party_contacts_party_id_parties_id_fk" FOREIGN KEY ("party_id") REFERENCES "public"."parties"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "party_roles" ADD CONSTRAINT "party_roles_party_id_parties_id_fk" FOREIGN KEY ("party_id") REFERENCES "public"."parties"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "profit_snapshots" ADD CONSTRAINT "profit_snapshots_execution_id_executions_id_fk" FOREIGN KEY ("execution_id") REFERENCES "public"."executions"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "settlement_lines" ADD CONSTRAINT "settlement_lines_revision_id_settlement_revisions_id_fk" FOREIGN KEY ("revision_id") REFERENCES "public"."settlement_revisions"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "settlement_lines" ADD CONSTRAINT "settlement_lines_execution_id_executions_id_fk" FOREIGN KEY ("execution_id") REFERENCES "public"."executions"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "settlement_periods" ADD CONSTRAINT "settlement_periods_deal_id_trade_deals_id_fk" FOREIGN KEY ("deal_id") REFERENCES "public"."trade_deals"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "settlement_periods" ADD CONSTRAINT "settlement_periods_party_id_parties_id_fk" FOREIGN KEY ("party_id") REFERENCES "public"."parties"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "settlement_revisions" ADD CONSTRAINT "settlement_revisions_period_id_settlement_periods_id_fk" FOREIGN KEY ("period_id") REFERENCES "public"."settlement_periods"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "trade_deals" ADD CONSTRAINT "trade_deals_category_id_categories_id_fk" FOREIGN KEY ("category_id") REFERENCES "public"."categories"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "idx_adjustments_period" ON "adjustments" USING btree ("period_id");--> statement-breakpoint
CREATE INDEX "idx_adjustments_execution" ON "adjustments" USING btree ("execution_id");--> statement-breakpoint
CREATE UNIQUE INDEX "uq_deal_leg_terms_direction" ON "deal_leg_terms" USING btree ("terms_version_id","direction");--> statement-breakpoint
CREATE INDEX "idx_deal_leg_terms_terms" ON "deal_leg_terms" USING btree ("terms_version_id");--> statement-breakpoint
CREATE INDEX "idx_deal_leg_terms_party" ON "deal_leg_terms" USING btree ("party_id");--> statement-breakpoint
CREATE UNIQUE INDEX "uq_deal_terms_deal_version" ON "deal_terms_versions" USING btree ("deal_id","version");--> statement-breakpoint
CREATE INDEX "idx_deal_terms_deal" ON "deal_terms_versions" USING btree ("deal_id");--> statement-breakpoint
CREATE INDEX "idx_direct_costs_terms" ON "direct_costs" USING btree ("terms_version_id");--> statement-breakpoint
CREATE UNIQUE INDEX "uq_document_links_identity" ON "document_links" USING btree ("document_id","linked_type","linked_id");--> statement-breakpoint
CREATE INDEX "idx_document_links_document" ON "document_links" USING btree ("document_id");--> statement-breakpoint
CREATE INDEX "idx_document_links_target" ON "document_links" USING btree ("linked_type","linked_id");--> statement-breakpoint
CREATE INDEX "idx_documents_owner" ON "documents" USING btree ("owner_auth_user_id");--> statement-breakpoint
CREATE INDEX "idx_executions_deal_date" ON "executions" USING btree ("deal_id","execution_date");--> statement-breakpoint
CREATE INDEX "idx_executions_terms" ON "executions" USING btree ("terms_version_id");--> statement-breakpoint
CREATE UNIQUE INDEX "uq_freight_allocations_order_execution" ON "freight_allocations" USING btree ("freight_order_id","execution_id");--> statement-breakpoint
CREATE INDEX "idx_freight_allocations_order" ON "freight_allocations" USING btree ("freight_order_id");--> statement-breakpoint
CREATE INDEX "idx_freight_allocations_execution" ON "freight_allocations" USING btree ("execution_id");--> statement-breakpoint
CREATE INDEX "idx_freight_orders_carrier" ON "freight_orders" USING btree ("carrier_party_id");--> statement-breakpoint
CREATE INDEX "idx_legal_contracts_deal" ON "legal_contracts" USING btree ("deal_id");--> statement-breakpoint
CREATE INDEX "idx_legal_contracts_party" ON "legal_contracts" USING btree ("party_id");--> statement-breakpoint
CREATE UNIQUE INDEX "uq_parties_name" ON "parties" USING btree ("name");--> statement-breakpoint
CREATE UNIQUE INDEX "uq_parties_tax_id" ON "parties" USING btree ("tax_id") WHERE "parties"."tax_id" is not null;--> statement-breakpoint
CREATE INDEX "idx_party_contacts_party_id" ON "party_contacts" USING btree ("party_id");--> statement-breakpoint
CREATE UNIQUE INDEX "uq_party_roles_party_role" ON "party_roles" USING btree ("party_id","role");--> statement-breakpoint
CREATE INDEX "idx_party_roles_party_id" ON "party_roles" USING btree ("party_id");--> statement-breakpoint
CREATE UNIQUE INDEX "uq_profit_snapshots_execution_revision" ON "profit_snapshots" USING btree ("execution_id","revision");--> statement-breakpoint
CREATE INDEX "idx_profit_snapshots_execution" ON "profit_snapshots" USING btree ("execution_id");--> statement-breakpoint
CREATE UNIQUE INDEX "uq_reporting_projection_owner_type" ON "reporting_projections" USING btree ("owner_auth_user_id","projection_type");--> statement-breakpoint
CREATE INDEX "idx_reporting_projection_owner" ON "reporting_projections" USING btree ("owner_auth_user_id");--> statement-breakpoint
CREATE UNIQUE INDEX "uq_settlement_lines_revision_execution" ON "settlement_lines" USING btree ("revision_id","execution_id");--> statement-breakpoint
CREATE INDEX "idx_settlement_lines_revision" ON "settlement_lines" USING btree ("revision_id");--> statement-breakpoint
CREATE INDEX "idx_settlement_lines_execution" ON "settlement_lines" USING btree ("execution_id");--> statement-breakpoint
CREATE UNIQUE INDEX "uq_settlement_period_identity" ON "settlement_periods" USING btree ("deal_id","direction","period_start","period_end");--> statement-breakpoint
CREATE INDEX "idx_settlement_periods_deal" ON "settlement_periods" USING btree ("deal_id");--> statement-breakpoint
CREATE INDEX "idx_settlement_periods_party" ON "settlement_periods" USING btree ("party_id");--> statement-breakpoint
CREATE UNIQUE INDEX "uq_settlement_revisions_number" ON "settlement_revisions" USING btree ("period_id","revision_number");--> statement-breakpoint
CREATE UNIQUE INDEX "uq_settlement_revisions_idempotency" ON "settlement_revisions" USING btree ("period_id","idempotency_key");--> statement-breakpoint
CREATE INDEX "idx_settlement_revisions_period" ON "settlement_revisions" USING btree ("period_id");--> statement-breakpoint
CREATE INDEX "idx_trade_deals_owner" ON "trade_deals" USING btree ("owner_auth_user_id");--> statement-breakpoint
CREATE INDEX "idx_trade_deals_category" ON "trade_deals" USING btree ("category_id");--> statement-breakpoint
CREATE INDEX "idx_audit_events_actor_created" ON "audit_events" USING btree ("actor_auth_user_id","created_at");--> statement-breakpoint
CREATE INDEX "idx_audit_events_target" ON "audit_events" USING btree ("target_type","target_id");