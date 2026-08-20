ALTER TABLE "legal_contract_revisions" ADD COLUMN "quantity_unit" text;--> statement-breakpoint
ALTER TABLE "legal_contract_revisions" ADD COLUMN "pricing_mode" text DEFAULT 'unit_price' NOT NULL;--> statement-breakpoint
ALTER TABLE "legal_contract_revisions" ADD COLUMN "total_amount" numeric(18, 2);--> statement-breakpoint
ALTER TABLE "legal_contracts" ADD COLUMN "quantity_unit" text;--> statement-breakpoint
ALTER TABLE "legal_contracts" ADD COLUMN "pricing_mode" text DEFAULT 'unit_price' NOT NULL;--> statement-breakpoint
ALTER TABLE "legal_contracts" ADD COLUMN "total_amount" numeric(18, 2);--> statement-breakpoint
UPDATE "legal_contracts" AS "contract"
SET "quantity_unit" = "product"."unit"
FROM "trade_deals" AS "deal"
JOIN "products" AS "product" ON "product"."id" = "deal"."product_id"
WHERE "contract"."deal_id" = "deal"."id" AND "contract"."quantity" IS NOT NULL AND "contract"."quantity_unit" IS NULL;--> statement-breakpoint
UPDATE "legal_contract_revisions" AS "revision"
SET "quantity_unit" = "contract"."quantity_unit"
FROM "legal_contracts" AS "contract"
WHERE "revision"."contract_id" = "contract"."id" AND "revision"."quantity" IS NOT NULL AND "revision"."quantity_unit" IS NULL;--> statement-breakpoint
ALTER TABLE "legal_contract_revisions" ADD CONSTRAINT "chk_legal_contract_revisions_pricing_mode" CHECK ("legal_contract_revisions"."pricing_mode" in ('unit_price', 'total_amount'));--> statement-breakpoint
ALTER TABLE "legal_contract_revisions" ADD CONSTRAINT "chk_legal_contract_revisions_total_amount" CHECK ("legal_contract_revisions"."total_amount" is null or "legal_contract_revisions"."total_amount" >= 0);--> statement-breakpoint
ALTER TABLE "legal_contracts" ADD CONSTRAINT "chk_legal_contracts_pricing_mode" CHECK ("legal_contracts"."pricing_mode" in ('unit_price', 'total_amount'));--> statement-breakpoint
ALTER TABLE "legal_contracts" ADD CONSTRAINT "chk_legal_contracts_total_amount" CHECK ("legal_contracts"."total_amount" is null or "legal_contracts"."total_amount" >= 0);
