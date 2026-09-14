CREATE TABLE "folio_source_bindings" (
	"id" text PRIMARY KEY NOT NULL,
	"source_table" text NOT NULL,
	"source_id" text NOT NULL,
	"folio_record_id" text NOT NULL,
	"field_bindings" jsonb NOT NULL,
	"record_versions" jsonb NOT NULL,
	"status" text DEFAULT 'pending' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "chk_folio_source_bindings_status" CHECK ("folio_source_bindings"."status" in ('pending', 'active'))
);
--> statement-breakpoint
CREATE UNIQUE INDEX "uq_folio_source_bindings_source" ON "folio_source_bindings" USING btree ("source_table","source_id");--> statement-breakpoint
CREATE UNIQUE INDEX "uq_folio_source_bindings_folio" ON "folio_source_bindings" USING btree ("source_table","folio_record_id");--> statement-breakpoint
CREATE INDEX "idx_folio_source_bindings_active_source" ON "folio_source_bindings" USING btree ("status","source_table","source_id");