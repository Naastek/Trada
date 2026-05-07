ALTER TABLE "inventories"
  ADD COLUMN IF NOT EXISTS "balance_date" date;--> statement-breakpoint
ALTER TABLE "inventory_snapshots"
  ADD COLUMN IF NOT EXISTS "balance_date" date;
