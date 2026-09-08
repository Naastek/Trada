CREATE TABLE "plan_amplification_publications" (
	"id" integer PRIMARY KEY NOT NULL,
	"version" integer NOT NULL,
	"revision" text NOT NULL,
	"published_by" text NOT NULL,
	"publisher_name" text NOT NULL,
	"published_at" timestamp with time zone DEFAULT now() NOT NULL,
	"settings_json" jsonb DEFAULT '{}'::jsonb NOT NULL,
	CONSTRAINT "plan_amplification_publications_singleton" CHECK ("plan_amplification_publications"."id" = 1),
	CONSTRAINT "plan_amplification_publications_version" CHECK ("plan_amplification_publications"."version" >= 0)
);
--> statement-breakpoint
CREATE TABLE "plan_amplification_receipts" (
	"user_id" text PRIMARY KEY NOT NULL,
	"seen_revision" text NOT NULL,
	"seen_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "plan_amplification_receipts" ADD CONSTRAINT "plan_amplification_receipts_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;