CREATE TABLE "folio_business_snapshots" (
	"id" text PRIMARY KEY NOT NULL,
	"source_table" text NOT NULL,
	"source_record_id" text NOT NULL,
	"references" jsonb NOT NULL,
	"fields" jsonb NOT NULL,
	"captured_by" text,
	"captured_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "folio_business_snapshots" ADD CONSTRAINT "folio_business_snapshots_captured_by_users_id_fk" FOREIGN KEY ("captured_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "uq_folio_business_snapshots_source" ON "folio_business_snapshots" USING btree ("source_table","source_record_id");--> statement-breakpoint
CREATE INDEX "idx_folio_business_snapshots_source" ON "folio_business_snapshots" USING btree ("source_table","source_record_id");