CREATE TABLE "customer_groups" (
	"id" text PRIMARY KEY NOT NULL,
	"name" text NOT NULL,
	"status" text DEFAULT 'active' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "chk_customer_groups_status" CHECK ("customer_groups"."status" in ('active', 'inactive'))
);
--> statement-breakpoint
ALTER TABLE "parties" ADD COLUMN "customer_group_id" text;--> statement-breakpoint
ALTER TABLE "trade_deals" ADD COLUMN "customer_group_id" text;--> statement-breakpoint
CREATE UNIQUE INDEX "uq_customer_groups_name" ON "customer_groups" USING btree ("name");--> statement-breakpoint
ALTER TABLE "parties" ADD CONSTRAINT "parties_customer_group_id_customer_groups_id_fk" FOREIGN KEY ("customer_group_id") REFERENCES "public"."customer_groups"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "trade_deals" ADD CONSTRAINT "trade_deals_customer_group_id_customer_groups_id_fk" FOREIGN KEY ("customer_group_id") REFERENCES "public"."customer_groups"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "idx_parties_customer_group" ON "parties" USING btree ("customer_group_id");--> statement-breakpoint
CREATE INDEX "idx_trade_deals_customer_group" ON "trade_deals" USING btree ("customer_group_id");