CREATE TABLE "pending_product_specifications" (
	"id" text PRIMARY KEY NOT NULL,
	"product_code" text NOT NULL,
	"product_name" text NOT NULL,
	"product_family" text NOT NULL,
	"specification" text NOT NULL,
	"specification_notes" text DEFAULT '' NOT NULL,
	"package_unit" text NOT NULL,
	"package_quantity" numeric(12, 3) NOT NULL,
	"measure_unit" text NOT NULL,
	"shelf_life_days" integer,
	"min_production_qty" numeric(12, 3),
	"status" text DEFAULT 'active' NOT NULL,
	"lifecycle" text DEFAULT 'pending' NOT NULL,
	"promoted_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "pending_product_specifications_lifecycle_check" CHECK ("pending_product_specifications"."lifecycle" in ('pending', 'promoted', 'deleted'))
);
--> statement-breakpoint
CREATE TABLE "product_units" (
	"id" text PRIMARY KEY NOT NULL,
	"kind" text NOT NULL,
	"name" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "product_units_kind_name_unique" UNIQUE("kind","name")
);
--> statement-breakpoint
ALTER TABLE "products" ADD COLUMN "package_quantity" numeric(12, 3);--> statement-breakpoint
ALTER TABLE "products" ADD COLUMN "measure_unit" text DEFAULT 'kg' NOT NULL;--> statement-breakpoint
ALTER TABLE "products" ADD COLUMN "specification_notes" text DEFAULT '' NOT NULL;--> statement-breakpoint
CREATE UNIQUE INDEX "pending_product_specifications_active_code_unique" ON "pending_product_specifications" USING btree ("product_code") WHERE "pending_product_specifications"."lifecycle" = 'pending';