CREATE TABLE "feishu_bitable_settings" (
	"id" text PRIMARY KEY NOT NULL,
	"bitable_app_token" text,
	"plan_table_id" text,
	"order_table_id" text,
	"field_mapping_json" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"last_probe_at" timestamp with time zone,
	"last_probe_status" text,
	"last_probe_error" text,
	"last_probe_tables_json" jsonb,
	"last_sync_at" timestamp with time zone,
	"last_sync_status" text,
	"last_sync_error" text,
	"last_sync_summary_json" jsonb,
	"updated_by" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "feishu_bitable_sync_runs" (
	"id" text PRIMARY KEY NOT NULL,
	"triggered_by" text,
	"started_at" timestamp with time zone DEFAULT now() NOT NULL,
	"finished_at" timestamp with time zone,
	"status" text NOT NULL,
	"summary_json" jsonb,
	"error_message" text
);
--> statement-breakpoint
ALTER TABLE "actual_pickups" ADD COLUMN "feishu_record_id" text;--> statement-breakpoint
ALTER TABLE "customer_plans" ADD COLUMN "feishu_record_id" text;--> statement-breakpoint
ALTER TABLE "feishu_bitable_settings" ADD CONSTRAINT "feishu_bitable_settings_updated_by_users_id_fk" FOREIGN KEY ("updated_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "feishu_bitable_sync_runs" ADD CONSTRAINT "feishu_bitable_sync_runs_triggered_by_users_id_fk" FOREIGN KEY ("triggered_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "idx_feishu_bitable_sync_runs_started_at" ON "feishu_bitable_sync_runs" USING btree ("started_at");--> statement-breakpoint
CREATE INDEX "idx_actual_pickups_feishu_record_id" ON "actual_pickups" USING btree ("feishu_record_id") WHERE "actual_pickups"."feishu_record_id" is not null;--> statement-breakpoint
CREATE INDEX "idx_customer_plans_feishu_record_id" ON "customer_plans" USING btree ("feishu_record_id") WHERE "customer_plans"."feishu_record_id" is not null;