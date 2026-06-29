ALTER TABLE "shipments" ADD COLUMN IF NOT EXISTS "inventory_entered_at" timestamptz;--> statement-breakpoint
ALTER TABLE "shipments" ADD COLUMN IF NOT EXISTS "inventory_entered_by" text REFERENCES "users"("id");--> statement-breakpoint
ALTER TABLE "shipments" ADD COLUMN IF NOT EXISTS "inventory_entry_snapshot_id" text REFERENCES "inventory_snapshots"("id");--> statement-breakpoint
ALTER TABLE "inventory_snapshots" ADD COLUMN IF NOT EXISTS "operator_id" text REFERENCES "users"("id");--> statement-breakpoint
ALTER TABLE "inventory_snapshots" ADD COLUMN IF NOT EXISTS "reason" text;--> statement-breakpoint
CREATE INDEX IF NOT EXISTS idx_shipments_unentered_expected_wh_product
  ON shipments (target_warehouse_id, product_id, expected_warehouse_date, expected_available_date, id)
  WHERE status NOT IN ('cancelled', 'deleted') AND inventory_entered_at IS NULL;
