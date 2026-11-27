CREATE TABLE IF NOT EXISTS "payment_reminder_settlements" (
	"reminder_key" text PRIMARY KEY NOT NULL,
	"direction" text NOT NULL,
	"settled_at" timestamp with time zone DEFAULT now() NOT NULL,
	"settled_by_auth_user_id" text NOT NULL,
	"note" text DEFAULT '' NOT NULL,
	CONSTRAINT "chk_payment_reminder_settlements_direction" CHECK ("direction" in ('payable', 'receivable'))
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "idx_payment_reminder_settlements_direction" ON "payment_reminder_settlements" USING btree ("direction");
