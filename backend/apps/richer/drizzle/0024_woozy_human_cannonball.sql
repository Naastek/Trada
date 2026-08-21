CREATE TABLE "other_cost_entries" (
	"id" text PRIMARY KEY NOT NULL,
	"cost_item_id" text NOT NULL,
	"entry_type" text NOT NULL,
	"amount" numeric(18, 2) NOT NULL,
	"occurred_on" date NOT NULL,
	"evidence_document_id" text,
	"notes" text DEFAULT '' NOT NULL,
	"created_by_auth_user_id" text NOT NULL,
	"idempotency_key" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "chk_other_cost_entries_type" CHECK ("other_cost_entries"."entry_type" in ('estimate', 'actual', 'offset')),
	CONSTRAINT "chk_other_cost_entries_amount" CHECK ("other_cost_entries"."amount" >= 0)
);
--> statement-breakpoint
CREATE TABLE "other_cost_items" (
	"id" text PRIMARY KEY NOT NULL,
	"contract_link_id" text NOT NULL,
	"cost_type" text NOT NULL,
	"label" text NOT NULL,
	"currency" text NOT NULL,
	"period_start" date,
	"period_end" date,
	"expected_payment_date" date,
	"notes" text DEFAULT '' NOT NULL,
	"created_by_auth_user_id" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "chk_other_cost_items_type" CHECK ("other_cost_items"."cost_type" in ('freight', 'warehousing', 'handling', 'customs', 'inspection', 'insurance', 'commission', 'other')),
	CONSTRAINT "chk_other_cost_items_currency" CHECK ("other_cost_items"."currency" in ('CNY', 'USD', 'HKD', 'EUR')),
	CONSTRAINT "chk_other_cost_items_dates" CHECK ("other_cost_items"."period_start" is null or "other_cost_items"."period_end" is null or "other_cost_items"."period_end" >= "other_cost_items"."period_start")
);
--> statement-breakpoint
ALTER TABLE "products" ALTER COLUMN "unit" SET DEFAULT '';--> statement-breakpoint
ALTER TABLE "other_cost_entries" ADD CONSTRAINT "other_cost_entries_cost_item_id_other_cost_items_id_fk" FOREIGN KEY ("cost_item_id") REFERENCES "public"."other_cost_items"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "other_cost_items" ADD CONSTRAINT "other_cost_items_contract_link_id_contract_links_id_fk" FOREIGN KEY ("contract_link_id") REFERENCES "public"."contract_links"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "idx_other_cost_entries_item" ON "other_cost_entries" USING btree ("cost_item_id");--> statement-breakpoint
CREATE UNIQUE INDEX "uq_other_cost_entries_idempotency" ON "other_cost_entries" USING btree ("cost_item_id","idempotency_key","entry_type");--> statement-breakpoint
CREATE INDEX "idx_other_cost_items_link" ON "other_cost_items" USING btree ("contract_link_id");--> statement-breakpoint
CREATE INDEX "idx_other_cost_items_type" ON "other_cost_items" USING btree ("cost_type");