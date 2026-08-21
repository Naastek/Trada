CREATE TABLE "legal_contract_products" (
	"contract_id" text NOT NULL,
	"product_id" text NOT NULL,
	"sort_order" integer NOT NULL,
	CONSTRAINT "chk_legal_contract_products_order" CHECK ("legal_contract_products"."sort_order" >= 0)
);
--> statement-breakpoint
CREATE TABLE "legal_contract_revision_products" (
	"contract_revision_id" text NOT NULL,
	"product_id" text NOT NULL,
	"sort_order" integer NOT NULL,
	CONSTRAINT "chk_legal_contract_revision_products_order" CHECK ("legal_contract_revision_products"."sort_order" >= 0)
);
--> statement-breakpoint
ALTER TABLE "legal_contract_products" ADD CONSTRAINT "legal_contract_products_contract_id_legal_contracts_id_fk" FOREIGN KEY ("contract_id") REFERENCES "public"."legal_contracts"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "legal_contract_products" ADD CONSTRAINT "legal_contract_products_product_id_products_id_fk" FOREIGN KEY ("product_id") REFERENCES "public"."products"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "legal_contract_revision_products" ADD CONSTRAINT "legal_contract_revision_products_contract_revision_id_legal_contract_revisions_id_fk" FOREIGN KEY ("contract_revision_id") REFERENCES "public"."legal_contract_revisions"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "legal_contract_revision_products" ADD CONSTRAINT "legal_contract_revision_products_product_id_products_id_fk" FOREIGN KEY ("product_id") REFERENCES "public"."products"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "uq_legal_contract_products_product" ON "legal_contract_products" USING btree ("contract_id","product_id");--> statement-breakpoint
CREATE UNIQUE INDEX "uq_legal_contract_products_order" ON "legal_contract_products" USING btree ("contract_id","sort_order");--> statement-breakpoint
CREATE INDEX "idx_legal_contract_products_product" ON "legal_contract_products" USING btree ("product_id");--> statement-breakpoint
CREATE UNIQUE INDEX "uq_legal_contract_revision_products_product" ON "legal_contract_revision_products" USING btree ("contract_revision_id","product_id");--> statement-breakpoint
CREATE UNIQUE INDEX "uq_legal_contract_revision_products_order" ON "legal_contract_revision_products" USING btree ("contract_revision_id","sort_order");--> statement-breakpoint
CREATE INDEX "idx_legal_contract_revision_products_product" ON "legal_contract_revision_products" USING btree ("product_id");--> statement-breakpoint
DO $$
BEGIN
	IF EXISTS (
		SELECT 1
		FROM "legal_contracts"
		INNER JOIN "trade_deals" ON "trade_deals"."id" = "legal_contracts"."deal_id"
		WHERE "trade_deals"."product_id" IS NULL
	) THEN
		RAISE EXCEPTION 'Richer contract product migration requires every historical contract business to have an explicit product_id; backfill the business product manually before retrying';
	END IF;
END $$;--> statement-breakpoint
INSERT INTO "legal_contract_products" ("contract_id", "product_id", "sort_order")
SELECT "legal_contracts"."id", "trade_deals"."product_id", 0
FROM "legal_contracts"
INNER JOIN "trade_deals" ON "trade_deals"."id" = "legal_contracts"."deal_id"
WHERE "trade_deals"."product_id" IS NOT NULL
ON CONFLICT DO NOTHING;--> statement-breakpoint
INSERT INTO "legal_contract_revision_products" ("contract_revision_id", "product_id", "sort_order")
SELECT "legal_contract_revisions"."id", "trade_deals"."product_id", 0
FROM "legal_contract_revisions"
INNER JOIN "legal_contracts" ON "legal_contracts"."id" = "legal_contract_revisions"."contract_id"
INNER JOIN "trade_deals" ON "trade_deals"."id" = "legal_contracts"."deal_id"
WHERE "trade_deals"."product_id" IS NOT NULL
ON CONFLICT DO NOTHING;
