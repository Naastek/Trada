CREATE TABLE "inventory_import_previews" (
	"token_hash" text PRIMARY KEY NOT NULL,
	"actor_id" text NOT NULL,
	"file_sha256" text NOT NULL,
	"template_id" text NOT NULL,
	"template_rule_digest" text NOT NULL,
	"balance_date" date NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "inventory_import_templates" (
	"id" text PRIMARY KEY NOT NULL,
	"name" text NOT NULL,
	"is_default" boolean DEFAULT false NOT NULL,
	"total_row_policy" text NOT NULL,
	"sheet_product_mappings" jsonb NOT NULL,
	"warehouse_column" text NOT NULL,
	"quantity_column" text NOT NULL,
	"data_start_row" integer NOT NULL,
	"quantity_unit" text NOT NULL,
	"warehouse_mappings" jsonb NOT NULL,
	"ignored_sheet_names" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"created_by" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "inventory_import_templates_name_unique" UNIQUE("name"),
	CONSTRAINT "chk_inventory_import_templates_total_row_policy" CHECK ("inventory_import_templates"."total_row_policy" in ('ignore', 'include')),
	CONSTRAINT "chk_inventory_import_templates_quantity_unit" CHECK ("inventory_import_templates"."quantity_unit" in ('ton', 'kilogram')),
	CONSTRAINT "chk_inventory_import_templates_data_start_row" CHECK ("inventory_import_templates"."data_start_row" >= 1)
);
--> statement-breakpoint
ALTER TABLE "inventory_import_previews" ADD CONSTRAINT "inventory_import_previews_actor_id_users_id_fk" FOREIGN KEY ("actor_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "inventory_import_previews" ADD CONSTRAINT "inventory_import_previews_template_id_inventory_import_templates_id_fk" FOREIGN KEY ("template_id") REFERENCES "public"."inventory_import_templates"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "inventory_import_templates" ADD CONSTRAINT "inventory_import_templates_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "idx_inventory_import_previews_expires_at" ON "inventory_import_previews" USING btree ("expires_at");--> statement-breakpoint
CREATE UNIQUE INDEX "idx_inventory_import_templates_one_default" ON "inventory_import_templates" USING btree ("is_default") WHERE "inventory_import_templates"."is_default" = true;