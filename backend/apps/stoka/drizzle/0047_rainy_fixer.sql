CREATE TABLE "feishu_inventory_source_previews" (
	"token_hash" text PRIMARY KEY NOT NULL,
	"actor_id" text NOT NULL,
	"settings_revision" text NOT NULL,
	"credentials_digest" text NOT NULL,
	"source_sha256" text NOT NULL,
	"source_revision" integer NOT NULL,
	"source_rules_digest" text NOT NULL,
	"current_snapshot_id" text,
	"inventory_digest" text NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "feishu_inventory_settings" ADD COLUMN "source_rules" jsonb;--> statement-breakpoint
ALTER TABLE "feishu_inventory_source_previews" ADD CONSTRAINT "feishu_inventory_source_previews_actor_id_users_id_fk" FOREIGN KEY ("actor_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "feishu_inventory_source_previews" ADD CONSTRAINT "feishu_inventory_source_previews_current_snapshot_id_shipment_schedule_snapshots_id_fk" FOREIGN KEY ("current_snapshot_id") REFERENCES "public"."shipment_schedule_snapshots"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "idx_feishu_inventory_source_previews_expires_at" ON "feishu_inventory_source_previews" USING btree ("expires_at");