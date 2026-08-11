CREATE TABLE "own_entities" (
	"id" text PRIMARY KEY NOT NULL,
	"name" text NOT NULL,
	"short_name" text,
	"tax_id" text,
	"status" text DEFAULT 'active' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "chk_own_entities_status" CHECK ("own_entities"."status" in ('active', 'inactive'))
);
--> statement-breakpoint
CREATE TABLE "products" (
	"id" text PRIMARY KEY NOT NULL,
	"code" text NOT NULL,
	"name" text NOT NULL,
	"category_id" text NOT NULL,
	"specification" text,
	"unit" text NOT NULL,
	"status" text DEFAULT 'active' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "chk_products_status" CHECK ("products"."status" in ('active', 'inactive'))
);
--> statement-breakpoint
ALTER TABLE "documents" DROP CONSTRAINT "chk_documents_kind";--> statement-breakpoint
DROP INDEX "uq_settlement_period_identity";--> statement-breakpoint
ALTER TABLE "settlement_periods" ADD COLUMN "legal_contract_id" text;--> statement-breakpoint
ALTER TABLE "products" ADD CONSTRAINT "products_category_id_categories_id_fk" FOREIGN KEY ("category_id") REFERENCES "public"."categories"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "uq_own_entities_name" ON "own_entities" USING btree ("name");--> statement-breakpoint
CREATE UNIQUE INDEX "uq_own_entities_tax_id" ON "own_entities" USING btree ("tax_id") WHERE "own_entities"."tax_id" is not null;--> statement-breakpoint
CREATE UNIQUE INDEX "uq_products_code" ON "products" USING btree ("code");--> statement-breakpoint
CREATE INDEX "idx_products_category" ON "products" USING btree ("category_id");--> statement-breakpoint
CREATE INDEX "idx_products_status" ON "products" USING btree ("status");--> statement-breakpoint
ALTER TABLE "settlement_periods" ADD CONSTRAINT "settlement_periods_legal_contract_id_legal_contracts_id_fk" FOREIGN KEY ("legal_contract_id") REFERENCES "public"."legal_contracts"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "uq_settlement_period_contract_identity" ON "settlement_periods" USING btree ("legal_contract_id","period_start","period_end") WHERE "settlement_periods"."legal_contract_id" is not null;--> statement-breakpoint
CREATE UNIQUE INDEX "uq_settlement_period_legacy_identity" ON "settlement_periods" USING btree ("deal_id","direction","period_start","period_end") WHERE "settlement_periods"."legal_contract_id" is null;--> statement-breakpoint
CREATE INDEX "idx_settlement_periods_contract" ON "settlement_periods" USING btree ("legal_contract_id");--> statement-breakpoint
ALTER TABLE "categories" ADD CONSTRAINT "chk_categories_status" CHECK ("categories"."status" in ('active', 'inactive'));--> statement-breakpoint
ALTER TABLE "documents" ADD CONSTRAINT "chk_documents_kind" CHECK ("documents"."document_kind" in ('main_contract', 'addendum', 'supporting', 'reconciliation_statement'));