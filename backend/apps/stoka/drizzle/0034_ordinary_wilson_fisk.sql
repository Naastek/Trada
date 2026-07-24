CREATE TABLE "shipment_import_mapping_revisions" (
	"source_key" text PRIMARY KEY NOT NULL,
	"revision" integer DEFAULT 0 NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "shipment_import_mappings" (
	"id" text PRIMARY KEY NOT NULL,
	"source_key" text NOT NULL,
	"kind" text NOT NULL,
	"source_value" text NOT NULL,
	"normalized_value" text NOT NULL,
	"resolution" text NOT NULL,
	"target_id" text,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_by" text,
	CONSTRAINT "shipment_import_mappings_source_key_kind_normalized_value_unique" UNIQUE("source_key","kind","normalized_value"),
	CONSTRAINT "chk_shipment_import_mapping_kind" CHECK ("shipment_import_mappings"."kind" in ('product', 'port')),
	CONSTRAINT "chk_shipment_import_mapping_resolution" CHECK ("shipment_import_mappings"."resolution" in ('mapped', 'ignored'))
);
--> statement-breakpoint
ALTER TABLE "shipments" ADD COLUMN "booking_no" text;--> statement-breakpoint
ALTER TABLE "shipments" ADD COLUMN "vessel_name" text;--> statement-breakpoint
ALTER TABLE "shipments" ADD COLUMN "import_source_key" text;--> statement-breakpoint
ALTER TABLE "shipments" ADD COLUMN "import_source_row_key" text;--> statement-breakpoint
ALTER TABLE "shipments" ADD COLUMN "import_source_metadata" jsonb;--> statement-breakpoint
ALTER TABLE "shipment_import_mappings" ADD CONSTRAINT "shipment_import_mappings_updated_by_users_id_fk" FOREIGN KEY ("updated_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "idx_shipment_import_mappings_source" ON "shipment_import_mappings" USING btree ("source_key","kind","normalized_value");--> statement-breakpoint
CREATE UNIQUE INDEX "idx_shipments_import_source_row" ON "shipments" USING btree ("import_source_key","import_source_row_key") WHERE "shipments"."import_source_key" is not null and "shipments"."import_source_row_key" is not null;