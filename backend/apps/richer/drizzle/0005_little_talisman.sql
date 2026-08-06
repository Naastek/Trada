CREATE TABLE "contract_document_heads" (
	"contract_id" text PRIMARY KEY NOT NULL,
	"document_id" text NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "contract_document_heads_document_id_unique" UNIQUE("document_id")
);
--> statement-breakpoint
ALTER TABLE "contract_document_heads" ADD CONSTRAINT "contract_document_heads_contract_id_legal_contracts_id_fk" FOREIGN KEY ("contract_id") REFERENCES "public"."legal_contracts"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "contract_document_heads" ADD CONSTRAINT "contract_document_heads_document_id_documents_id_fk" FOREIGN KEY ("document_id") REFERENCES "public"."documents"("id") ON DELETE no action ON UPDATE no action;