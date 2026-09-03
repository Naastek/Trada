CREATE TABLE "shipment_schedule_lines" (
	"id" text PRIMARY KEY NOT NULL,
	"snapshot_id" text NOT NULL,
	"product_id" text NOT NULL,
	"target_warehouse_id" text NOT NULL,
	"quantity_ton" numeric(12, 3) NOT NULL,
	"schedule_year" integer NOT NULL,
	"schedule_week" integer NOT NULL,
	"available_date" date NOT NULL,
	"sheet_name" text NOT NULL,
	"row_number" integer NOT NULL,
	"column_name" text NOT NULL,
	CONSTRAINT "shipment_schedule_lines_snapshot_id_product_id_target_warehouse_id_schedule_year_schedule_week_unique" UNIQUE("snapshot_id","product_id","target_warehouse_id","schedule_year","schedule_week")
);
--> statement-breakpoint
CREATE TABLE "shipment_schedule_previews" (
	"token_hash" text PRIMARY KEY NOT NULL,
	"actor_id" text NOT NULL,
	"file_sha256" text NOT NULL,
	"template_id" text NOT NULL,
	"template_rule_digest" text NOT NULL,
	"snapshot_date" date NOT NULL,
	"schedule_year" integer NOT NULL,
	"current_snapshot_id" text,
	"expires_at" timestamp with time zone NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "shipment_schedule_snapshots" (
	"id" text PRIMARY KEY NOT NULL,
	"snapshot_date" date NOT NULL,
	"schedule_year" integer NOT NULL,
	"template_id" text NOT NULL,
	"template_name" text NOT NULL,
	"template_rules" jsonb NOT NULL,
	"file_sha256" text NOT NULL,
	"is_current" boolean DEFAULT false NOT NULL,
	"confirmed_by" text,
	"confirmed_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "shipment_schedule_lines" ADD CONSTRAINT "shipment_schedule_lines_snapshot_id_shipment_schedule_snapshots_id_fk" FOREIGN KEY ("snapshot_id") REFERENCES "public"."shipment_schedule_snapshots"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "shipment_schedule_lines" ADD CONSTRAINT "shipment_schedule_lines_product_id_products_id_fk" FOREIGN KEY ("product_id") REFERENCES "public"."products"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "shipment_schedule_lines" ADD CONSTRAINT "shipment_schedule_lines_target_warehouse_id_warehouses_id_fk" FOREIGN KEY ("target_warehouse_id") REFERENCES "public"."warehouses"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "shipment_schedule_previews" ADD CONSTRAINT "shipment_schedule_previews_actor_id_users_id_fk" FOREIGN KEY ("actor_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "shipment_schedule_previews" ADD CONSTRAINT "shipment_schedule_previews_template_id_inventory_import_templates_id_fk" FOREIGN KEY ("template_id") REFERENCES "public"."inventory_import_templates"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "shipment_schedule_previews" ADD CONSTRAINT "shipment_schedule_previews_current_snapshot_id_shipment_schedule_snapshots_id_fk" FOREIGN KEY ("current_snapshot_id") REFERENCES "public"."shipment_schedule_snapshots"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "shipment_schedule_snapshots" ADD CONSTRAINT "shipment_schedule_snapshots_template_id_inventory_import_templates_id_fk" FOREIGN KEY ("template_id") REFERENCES "public"."inventory_import_templates"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "shipment_schedule_snapshots" ADD CONSTRAINT "shipment_schedule_snapshots_confirmed_by_users_id_fk" FOREIGN KEY ("confirmed_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "idx_shipment_schedule_lines_available" ON "shipment_schedule_lines" USING btree ("snapshot_id","available_date","product_id","target_warehouse_id");--> statement-breakpoint
CREATE INDEX "idx_shipment_schedule_previews_expires_at" ON "shipment_schedule_previews" USING btree ("expires_at");--> statement-breakpoint
CREATE UNIQUE INDEX "uniq_shipment_schedule_current_snapshot" ON "shipment_schedule_snapshots" USING btree ("is_current") WHERE "shipment_schedule_snapshots"."is_current";--> statement-breakpoint
CREATE INDEX "idx_shipment_schedule_snapshots_date" ON "shipment_schedule_snapshots" USING btree ("snapshot_date" DESC NULLS LAST,"confirmed_at" DESC NULLS LAST);