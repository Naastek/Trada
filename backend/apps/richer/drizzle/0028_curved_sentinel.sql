CREATE TABLE "input_draft_attachments" (
	"id" text PRIMARY KEY NOT NULL,
	"draft_id" text NOT NULL,
	"owner_auth_user_id" text NOT NULL,
	"root_attachment_id" text NOT NULL,
	"generation" integer DEFAULT 1 NOT NULL,
	"role" text NOT NULL,
	"file_name" text NOT NULL,
	"mime_type" text NOT NULL,
	"byte_size" integer NOT NULL,
	"sha256" text NOT NULL,
	"storage_key" text NOT NULL,
	"is_current" integer DEFAULT 1 NOT NULL,
	"removed_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "input_draft_attachments_storage_key_unique" UNIQUE("storage_key"),
	CONSTRAINT "chk_input_draft_attachments_generation" CHECK ("input_draft_attachments"."generation" > 0),
	CONSTRAINT "chk_input_draft_attachments_role" CHECK ("input_draft_attachments"."role" in ('main_contract', 'quotation', 'addendum', 'order', 'supporting', 'reconciliation_statement')),
	CONSTRAINT "chk_input_draft_attachments_mime" CHECK ("input_draft_attachments"."mime_type" in ('application/pdf', 'image/png', 'image/jpeg')),
	CONSTRAINT "chk_input_draft_attachments_size" CHECK ("input_draft_attachments"."byte_size" > 0 and "input_draft_attachments"."byte_size" <= 10485760),
	CONSTRAINT "chk_input_draft_attachments_current" CHECK ("input_draft_attachments"."is_current" in (0, 1))
);
--> statement-breakpoint
CREATE TABLE "input_draft_requests" (
	"id" text PRIMARY KEY NOT NULL,
	"operation" text NOT NULL,
	"idempotency_key" text NOT NULL,
	"actor_auth_user_id" text NOT NULL,
	"request_fingerprint" text NOT NULL,
	"draft_id" text NOT NULL,
	"result_version" integer NOT NULL,
	"attachment_id" text,
	"completed_resource_type" text,
	"completed_resource_id" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "chk_input_draft_requests_result_version" CHECK ("input_draft_requests"."result_version" > 0)
);
--> statement-breakpoint
CREATE TABLE "input_drafts" (
	"id" text PRIMARY KEY NOT NULL,
	"owner_auth_user_id" text NOT NULL,
	"form_kind" text NOT NULL,
	"deal_id" text,
	"target_id" text,
	"schema_version" integer DEFAULT 1 NOT NULL,
	"version" integer DEFAULT 1 NOT NULL,
	"base_version" text,
	"status" text DEFAULT 'editing' NOT NULL,
	"fields" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"completed_resource_type" text,
	"completed_resource_id" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "chk_input_drafts_form_kind" CHECK ("input_drafts"."form_kind" in ('trade_deal', 'legal_contract', 'execution_basis', 'execution', 'freight', 'other_cost', 'settlement', 'attachment_note')),
	CONSTRAINT "chk_input_drafts_schema_version" CHECK ("input_drafts"."schema_version" > 0),
	CONSTRAINT "chk_input_drafts_version" CHECK ("input_drafts"."version" > 0),
	CONSTRAINT "chk_input_drafts_status" CHECK ("input_drafts"."status" in ('editing', 'submitting', 'completed', 'archived')),
	CONSTRAINT "chk_input_drafts_completion" CHECK (("input_drafts"."status" = 'completed' and "input_drafts"."completed_resource_type" is not null and "input_drafts"."completed_resource_id" is not null) or ("input_drafts"."status" <> 'completed' and "input_drafts"."completed_resource_type" is null and "input_drafts"."completed_resource_id" is null))
);
--> statement-breakpoint
CREATE TABLE "verified_profit_declarations" (
	"id" text PRIMARY KEY NOT NULL,
	"deal_id" text NOT NULL,
	"month" date NOT NULL,
	"currency" text NOT NULL,
	"revision" integer NOT NULL,
	"components" jsonb NOT NULL,
	"reason" text NOT NULL,
	"evidence_document_ids" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"created_by_auth_user_id" text NOT NULL,
	"idempotency_key" text NOT NULL,
	"input_hash" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "chk_verified_profit_declarations_month" CHECK (extract(day from "verified_profit_declarations"."month") = 1),
	CONSTRAINT "chk_verified_profit_declarations_currency" CHECK ("verified_profit_declarations"."currency" in ('CNY', 'USD', 'HKD', 'EUR')),
	CONSTRAINT "chk_verified_profit_declarations_revision" CHECK ("verified_profit_declarations"."revision" > 0)
);
--> statement-breakpoint
ALTER TABLE "input_draft_attachments" ADD CONSTRAINT "input_draft_attachments_draft_id_input_drafts_id_fk" FOREIGN KEY ("draft_id") REFERENCES "public"."input_drafts"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "input_draft_requests" ADD CONSTRAINT "input_draft_requests_draft_id_input_drafts_id_fk" FOREIGN KEY ("draft_id") REFERENCES "public"."input_drafts"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "input_draft_requests" ADD CONSTRAINT "input_draft_requests_attachment_id_input_draft_attachments_id_fk" FOREIGN KEY ("attachment_id") REFERENCES "public"."input_draft_attachments"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "input_drafts" ADD CONSTRAINT "input_drafts_deal_id_trade_deals_id_fk" FOREIGN KEY ("deal_id") REFERENCES "public"."trade_deals"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "verified_profit_declarations" ADD CONSTRAINT "verified_profit_declarations_deal_id_trade_deals_id_fk" FOREIGN KEY ("deal_id") REFERENCES "public"."trade_deals"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "uq_input_draft_attachments_generation" ON "input_draft_attachments" USING btree ("root_attachment_id","generation");--> statement-breakpoint
CREATE INDEX "idx_input_draft_attachments_draft" ON "input_draft_attachments" USING btree ("draft_id","created_at");--> statement-breakpoint
CREATE INDEX "idx_input_draft_attachments_owner" ON "input_draft_attachments" USING btree ("owner_auth_user_id");--> statement-breakpoint
CREATE UNIQUE INDEX "uq_input_draft_requests_operation_key" ON "input_draft_requests" USING btree ("operation","idempotency_key");--> statement-breakpoint
CREATE INDEX "idx_input_draft_requests_actor" ON "input_draft_requests" USING btree ("actor_auth_user_id","created_at");--> statement-breakpoint
CREATE INDEX "idx_input_draft_requests_draft" ON "input_draft_requests" USING btree ("draft_id","created_at");--> statement-breakpoint
CREATE INDEX "idx_input_drafts_owner_updated" ON "input_drafts" USING btree ("owner_auth_user_id","updated_at");--> statement-breakpoint
CREATE INDEX "idx_input_drafts_owner_kind" ON "input_drafts" USING btree ("owner_auth_user_id","form_kind");--> statement-breakpoint
CREATE INDEX "idx_input_drafts_deal" ON "input_drafts" USING btree ("deal_id");--> statement-breakpoint
CREATE UNIQUE INDEX "uq_verified_profit_declarations_revision" ON "verified_profit_declarations" USING btree ("deal_id","month","currency","revision");--> statement-breakpoint
CREATE UNIQUE INDEX "uq_verified_profit_declarations_idempotency" ON "verified_profit_declarations" USING btree ("deal_id","idempotency_key");--> statement-breakpoint
CREATE INDEX "idx_verified_profit_declarations_scope" ON "verified_profit_declarations" USING btree ("deal_id","month","currency");