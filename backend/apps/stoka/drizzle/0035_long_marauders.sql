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
	"created_by" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "inventory_import_templates_name_unique" UNIQUE("name"),
	CONSTRAINT "chk_inventory_import_templates_total_row_policy" CHECK ("inventory_import_templates"."total_row_policy" in ('ignore', 'include')),
	CONSTRAINT "chk_inventory_import_templates_quantity_unit" CHECK ("inventory_import_templates"."quantity_unit" in ('ton', 'kilogram')),
	CONSTRAINT "chk_inventory_import_templates_data_start_row" CHECK ("inventory_import_templates"."data_start_row" >= 1)
);
--> statement-breakpoint
CREATE UNIQUE INDEX "idx_inventory_import_templates_one_default" ON "inventory_import_templates" USING btree ("is_default") WHERE "inventory_import_templates"."is_default" = true;