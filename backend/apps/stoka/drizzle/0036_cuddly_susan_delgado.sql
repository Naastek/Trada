CREATE TABLE "inventory_import_previews" (
	"token_hash" text PRIMARY KEY NOT NULL,
	"actor_id" text NOT NULL,
	"file_sha256" text NOT NULL,
	"template_id" text NOT NULL,
	"template_rule_digest" text NOT NULL,
	"balance_date" date NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "inventory_import_templates" ADD COLUMN "ignored_sheet_names" jsonb DEFAULT '[]'::jsonb NOT NULL;--> statement-breakpoint
ALTER TABLE "inventory_import_previews" ADD CONSTRAINT "inventory_import_previews_actor_id_users_id_fk" FOREIGN KEY ("actor_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "inventory_import_previews" ADD CONSTRAINT "inventory_import_previews_template_id_inventory_import_templates_id_fk" FOREIGN KEY ("template_id") REFERENCES "public"."inventory_import_templates"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "idx_inventory_import_previews_expires_at" ON "inventory_import_previews" USING btree ("expires_at");