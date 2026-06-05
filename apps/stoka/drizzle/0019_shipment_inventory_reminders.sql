ALTER TABLE "shipments" ADD COLUMN IF NOT EXISTS "inventory_reminder_notified_at" timestamptz;--> statement-breakpoint
ALTER TABLE "shipments" ADD COLUMN IF NOT EXISTS "inventory_reminder_notified_by" text REFERENCES "users"("id");
