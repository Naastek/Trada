ALTER TABLE "trade_deals" ADD COLUMN IF NOT EXISTS "trade_type" text;
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "idx_trade_deals_trade_type" ON "trade_deals" ("trade_type");
--> statement-breakpoint
ALTER TABLE "other_cost_items" ADD COLUMN IF NOT EXISTS "contract_id" text REFERENCES "legal_contracts"("id");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "idx_other_cost_items_contract" ON "other_cost_items" ("contract_id");
--> statement-breakpoint
ALTER TABLE "other_cost_items" DROP CONSTRAINT IF EXISTS "chk_other_cost_items_type";
--> statement-breakpoint
ALTER TABLE "other_cost_items" ADD CONSTRAINT "chk_other_cost_items_type" CHECK ("cost_type" in ('freight', 'warehousing', 'handling', 'customs', 'inspection', 'insurance', 'commission', 'sample', 'other'));
