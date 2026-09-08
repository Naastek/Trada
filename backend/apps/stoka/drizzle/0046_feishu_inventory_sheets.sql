CREATE TABLE "feishu_inventory_previews" (
	"token_hash" text PRIMARY KEY NOT NULL,
	"actor_id" text NOT NULL,
	"settings_revision" text NOT NULL,
	"credentials_digest" text NOT NULL,
	"source_sha256" text NOT NULL,
	"source_revision" integer NOT NULL,
	"template_id" text NOT NULL,
	"template_rule_digest" text NOT NULL,
	"current_snapshot_id" text,
	"inventory_digest" text NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "feishu_inventory_settings" (
	"id" text PRIMARY KEY NOT NULL,
	"source_url" text NOT NULL,
	"template_id" text,
	"revision" text NOT NULL,
	"document_title" text,
	"last_read_at" timestamp with time zone,
	"last_read_status" text,
	"last_read_error" text,
	"last_sync_at" timestamp with time zone,
	"last_sync_status" text,
	"last_sync_error" text,
	"last_snapshot_id" text,
	"updated_by" text,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "shipment_schedule_snapshots" ADD COLUMN "sheet_sources" jsonb DEFAULT '[]'::jsonb NOT NULL;--> statement-breakpoint
ALTER TABLE "shipment_schedule_snapshots" ADD COLUMN "source_document" jsonb;--> statement-breakpoint
ALTER TABLE "feishu_inventory_previews" ADD CONSTRAINT "feishu_inventory_previews_actor_id_users_id_fk" FOREIGN KEY ("actor_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "feishu_inventory_previews" ADD CONSTRAINT "feishu_inventory_previews_template_id_inventory_import_templates_id_fk" FOREIGN KEY ("template_id") REFERENCES "public"."inventory_import_templates"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "feishu_inventory_previews" ADD CONSTRAINT "feishu_inventory_previews_current_snapshot_id_shipment_schedule_snapshots_id_fk" FOREIGN KEY ("current_snapshot_id") REFERENCES "public"."shipment_schedule_snapshots"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "feishu_inventory_settings" ADD CONSTRAINT "feishu_inventory_settings_template_id_inventory_import_templates_id_fk" FOREIGN KEY ("template_id") REFERENCES "public"."inventory_import_templates"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "feishu_inventory_settings" ADD CONSTRAINT "feishu_inventory_settings_updated_by_users_id_fk" FOREIGN KEY ("updated_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "idx_feishu_inventory_previews_expires_at" ON "feishu_inventory_previews" USING btree ("expires_at");