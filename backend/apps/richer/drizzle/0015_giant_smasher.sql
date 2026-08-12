CREATE TABLE "customer_titles" (
	"id" text PRIMARY KEY NOT NULL,
	"customer_party_id" text NOT NULL,
	"name" text NOT NULL,
	"tax_id" text,
	"status" text DEFAULT 'active' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "chk_customer_titles_status" CHECK ("customer_titles"."status" in ('active', 'inactive'))
);
--> statement-breakpoint
ALTER TABLE "legal_contract_revisions" ADD COLUMN "customer_title_id" text;--> statement-breakpoint
ALTER TABLE "legal_contracts" ADD COLUMN "customer_title_id" text;--> statement-breakpoint
ALTER TABLE "customer_titles" ADD CONSTRAINT "customer_titles_customer_party_id_parties_id_fk" FOREIGN KEY ("customer_party_id") REFERENCES "public"."parties"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "uq_customer_titles_id_customer" ON "customer_titles" USING btree ("id","customer_party_id");--> statement-breakpoint
CREATE UNIQUE INDEX "uq_customer_titles_customer_name" ON "customer_titles" USING btree ("customer_party_id","name");--> statement-breakpoint
CREATE UNIQUE INDEX "uq_customer_titles_tax_id" ON "customer_titles" USING btree ("tax_id") WHERE "customer_titles"."tax_id" is not null;--> statement-breakpoint
CREATE INDEX "idx_customer_titles_customer" ON "customer_titles" USING btree ("customer_party_id");--> statement-breakpoint
ALTER TABLE "legal_contract_revisions" ADD CONSTRAINT "legal_contract_revisions_customer_title_id_customer_titles_id_fk" FOREIGN KEY ("customer_title_id") REFERENCES "public"."customer_titles"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "legal_contract_revisions" ADD CONSTRAINT "fk_legal_contract_revisions_customer_title_party" FOREIGN KEY ("customer_title_id","party_id") REFERENCES "public"."customer_titles"("id","customer_party_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "legal_contracts" ADD CONSTRAINT "legal_contracts_customer_title_id_customer_titles_id_fk" FOREIGN KEY ("customer_title_id") REFERENCES "public"."customer_titles"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "legal_contracts" ADD CONSTRAINT "fk_legal_contracts_customer_title_party" FOREIGN KEY ("customer_title_id","party_id") REFERENCES "public"."customer_titles"("id","customer_party_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "idx_legal_contract_revisions_customer_title" ON "legal_contract_revisions" USING btree ("customer_title_id");--> statement-breakpoint
CREATE INDEX "idx_legal_contracts_customer_title" ON "legal_contracts" USING btree ("customer_title_id");--> statement-breakpoint
ALTER TABLE "legal_contracts" ADD CONSTRAINT "chk_legal_contracts_customer_title_direction" CHECK (("legal_contracts"."direction" = 'purchase' and "legal_contracts"."customer_title_id" is null) or "legal_contracts"."direction" = 'sale');