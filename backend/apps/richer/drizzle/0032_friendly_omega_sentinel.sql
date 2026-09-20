CREATE TABLE "folio_reference_snapshots" (
	"id" text PRIMARY KEY NOT NULL,
	"owner_type" text NOT NULL,
	"owner_id" text NOT NULL,
	"source_table" text NOT NULL,
	"source_record_id" text NOT NULL,
	"selection_mode" text NOT NULL,
	"snapshot" jsonb NOT NULL,
	"is_current" boolean DEFAULT true NOT NULL,
	"selected_at" timestamp with time zone NOT NULL,
	CONSTRAINT "chk_folio_reference_snapshot_owner" CHECK ("folio_reference_snapshots"."owner_type" in ('trade_deal', 'legal_contract_revision', 'freight_order', 'input_draft')),
	CONSTRAINT "chk_folio_reference_snapshot_mode" CHECK ("folio_reference_snapshots"."selection_mode" in ('initial', 'reselect'))
);
--> statement-breakpoint
CREATE UNIQUE INDEX "uq_folio_reference_snapshot_owner_source_current" ON "folio_reference_snapshots" USING btree ("owner_type","owner_id","source_table","source_record_id") WHERE "folio_reference_snapshots"."is_current";--> statement-breakpoint
CREATE INDEX "idx_folio_reference_snapshot_owner" ON "folio_reference_snapshots" USING btree ("owner_type","owner_id");