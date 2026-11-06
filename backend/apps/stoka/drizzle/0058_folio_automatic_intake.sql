CREATE TABLE "folio_intake_sources" (
  "source_id" text PRIMARY KEY NOT NULL,
  "source_table" text NOT NULL,
  "fields" jsonb NOT NULL,
  "configuration" jsonb DEFAULT '{}'::jsonb NOT NULL,
  "missing_fields" jsonb DEFAULT '[]'::jsonb NOT NULL,
  "business_ready" boolean DEFAULT false NOT NULL,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  "updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
