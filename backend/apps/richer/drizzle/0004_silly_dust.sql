CREATE TABLE "legal_contract_revisions" (
	"id" text PRIMARY KEY NOT NULL,
	"contract_id" text NOT NULL,
	"revision_number" integer NOT NULL,
	"amendment_type" text NOT NULL,
	"change_reason" text DEFAULT '' NOT NULL,
	"contract_number" text NOT NULL,
	"signed_date" date,
	"effective_date" date,
	"expiry_date" date,
	"status" text NOT NULL,
	"created_by_auth_user_id" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "chk_legal_contract_revisions_type" CHECK ("legal_contract_revisions"."amendment_type" in ('initial', 'administrative', 'content_update', 'renewal', 'termination')),
	CONSTRAINT "chk_legal_contract_revisions_status" CHECK ("legal_contract_revisions"."status" in ('draft', 'effective', 'terminated', 'expired', 'archived'))
);
--> statement-breakpoint
ALTER TABLE "documents" ADD COLUMN "root_document_id" text;--> statement-breakpoint
ALTER TABLE "documents" ADD COLUMN "version" integer DEFAULT 1 NOT NULL;--> statement-breakpoint
ALTER TABLE "documents" ADD COLUMN "is_current" integer DEFAULT 1 NOT NULL;--> statement-breakpoint
ALTER TABLE "documents" ADD COLUMN "document_kind" text DEFAULT 'supporting' NOT NULL;--> statement-breakpoint
ALTER TABLE "documents" ADD COLUMN "change_reason" text DEFAULT '' NOT NULL;--> statement-breakpoint
ALTER TABLE "legal_contracts" ADD COLUMN "effective_date" date;--> statement-breakpoint
ALTER TABLE "legal_contracts" ADD COLUMN "expiry_date" date;--> statement-breakpoint
ALTER TABLE "legal_contracts" ADD COLUMN "status" text DEFAULT 'draft' NOT NULL;--> statement-breakpoint
ALTER TABLE "legal_contracts" ADD COLUMN "current_revision" integer DEFAULT 1 NOT NULL;--> statement-breakpoint
ALTER TABLE "legal_contracts" ADD COLUMN "owner_auth_user_id" text DEFAULT 'system' NOT NULL;--> statement-breakpoint
ALTER TABLE "legal_contracts" ADD COLUMN "updated_at" timestamp with time zone DEFAULT now() NOT NULL;--> statement-breakpoint
UPDATE "documents" SET "root_document_id" = "id" WHERE "root_document_id" IS NULL;--> statement-breakpoint
UPDATE "legal_contracts" SET "status" = 'draft';--> statement-breakpoint
INSERT INTO "legal_contract_revisions" ("id","contract_id","revision_number","amendment_type","change_reason","contract_number","signed_date","effective_date","expiry_date","status","created_by_auth_user_id","created_at")
SELECT 'legacy-' || "id","id",1,'initial','历史合同迁移',"contract_number","signed_date","effective_date","expiry_date","status",'system',"created_at" FROM "legal_contracts";--> statement-breakpoint
ALTER TABLE "legal_contract_revisions" ADD CONSTRAINT "legal_contract_revisions_contract_id_legal_contracts_id_fk" FOREIGN KEY ("contract_id") REFERENCES "public"."legal_contracts"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "uq_legal_contract_revisions_number" ON "legal_contract_revisions" USING btree ("contract_id","revision_number");--> statement-breakpoint
CREATE INDEX "idx_legal_contract_revisions_contract" ON "legal_contract_revisions" USING btree ("contract_id");--> statement-breakpoint
CREATE INDEX "idx_documents_root_version" ON "documents" USING btree ("root_document_id","version");--> statement-breakpoint
CREATE INDEX "idx_legal_contracts_status" ON "legal_contracts" USING btree ("status");--> statement-breakpoint
ALTER TABLE "documents" ADD CONSTRAINT "chk_documents_version" CHECK ("documents"."version" > 0);--> statement-breakpoint
ALTER TABLE "documents" ADD CONSTRAINT "chk_documents_current" CHECK ("documents"."is_current" in (0, 1));--> statement-breakpoint
ALTER TABLE "documents" ADD CONSTRAINT "chk_documents_kind" CHECK ("documents"."document_kind" in ('main_contract', 'addendum', 'supporting'));--> statement-breakpoint
ALTER TABLE "legal_contracts" ADD CONSTRAINT "chk_legal_contracts_status" CHECK ("legal_contracts"."status" in ('draft', 'effective', 'terminated', 'expired', 'archived'));--> statement-breakpoint
ALTER TABLE "legal_contracts" ADD CONSTRAINT "chk_legal_contracts_dates" CHECK ("legal_contracts"."expiry_date" is null or "legal_contracts"."effective_date" is null or "legal_contracts"."expiry_date" >= "legal_contracts"."effective_date");
