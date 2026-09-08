ALTER TABLE "inventories" ADD COLUMN "source_snapshot_id" text;--> statement-breakpoint
ALTER TABLE "inventory_snapshots" ADD COLUMN "source_snapshot_id" text;