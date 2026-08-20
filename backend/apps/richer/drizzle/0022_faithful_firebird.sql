CREATE TABLE "contract_links" (
	"id" text PRIMARY KEY NOT NULL,
	"deal_id" text NOT NULL,
	"purchase_contract_id" text NOT NULL,
	"sale_contract_id" text NOT NULL,
	"created_by_auth_user_id" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "chk_contract_links_distinct" CHECK ("contract_links"."purchase_contract_id" <> "contract_links"."sale_contract_id")
);
--> statement-breakpoint
ALTER TABLE "contract_links" ADD CONSTRAINT "contract_links_deal_id_trade_deals_id_fk" FOREIGN KEY ("deal_id") REFERENCES "public"."trade_deals"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "contract_links" ADD CONSTRAINT "contract_links_purchase_contract_id_legal_contracts_id_fk" FOREIGN KEY ("purchase_contract_id") REFERENCES "public"."legal_contracts"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "contract_links" ADD CONSTRAINT "contract_links_sale_contract_id_legal_contracts_id_fk" FOREIGN KEY ("sale_contract_id") REFERENCES "public"."legal_contracts"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "contract_links" ADD CONSTRAINT "fk_contract_links_purchase_deal" FOREIGN KEY ("deal_id","purchase_contract_id") REFERENCES "public"."legal_contracts"("deal_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "contract_links" ADD CONSTRAINT "fk_contract_links_sale_deal" FOREIGN KEY ("deal_id","sale_contract_id") REFERENCES "public"."legal_contracts"("deal_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "uq_contract_links_pair" ON "contract_links" USING btree ("purchase_contract_id","sale_contract_id");--> statement-breakpoint
CREATE INDEX "idx_contract_links_deal" ON "contract_links" USING btree ("deal_id");--> statement-breakpoint
CREATE INDEX "idx_contract_links_purchase" ON "contract_links" USING btree ("purchase_contract_id");--> statement-breakpoint
CREATE INDEX "idx_contract_links_sale" ON "contract_links" USING btree ("sale_contract_id");--> statement-breakpoint
INSERT INTO "contract_links" ("id", "deal_id", "purchase_contract_id", "sale_contract_id", "created_by_auth_user_id", "created_at")
SELECT
	'execution-pair-' || md5("purchase_contract_id" || ':' || "sale_contract_id"),
	min("deal_id"),
	"purchase_contract_id",
	"sale_contract_id",
	min("created_by_auth_user_id"),
	min("created_at")
FROM "executions"
WHERE "purchase_contract_id" IS NOT NULL AND "sale_contract_id" IS NOT NULL
GROUP BY "purchase_contract_id", "sale_contract_id"
ON CONFLICT ("purchase_contract_id", "sale_contract_id") DO NOTHING;
