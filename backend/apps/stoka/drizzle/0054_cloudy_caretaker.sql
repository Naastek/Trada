CREATE TABLE "folio_source_availability" (
	"source_table" text NOT NULL,
	"source_id" text NOT NULL,
	"availability" text NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "folio_source_availability_source_table_source_id_pk" PRIMARY KEY("source_table","source_id"),
	CONSTRAINT "chk_folio_source_availability" CHECK ("folio_source_availability"."availability" in ('available', 'archived'))
);
