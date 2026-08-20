CREATE TABLE "document_cleanup_jobs" (
	"id" text PRIMARY KEY NOT NULL,
	"storage_key" text NOT NULL,
	"attempts" integer DEFAULT 0 NOT NULL,
	"last_error" text DEFAULT '' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "document_cleanup_jobs_storage_key_unique" UNIQUE("storage_key")
);
--> statement-breakpoint
CREATE INDEX "idx_document_cleanup_jobs_created" ON "document_cleanup_jobs" USING btree ("created_at");