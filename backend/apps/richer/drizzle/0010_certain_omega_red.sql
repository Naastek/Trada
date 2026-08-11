ALTER TABLE "trade_deals" DROP CONSTRAINT "chk_trade_deals_quantity";--> statement-breakpoint
ALTER TABLE "trade_deals" DROP CONSTRAINT "chk_trade_deals_dates";--> statement-breakpoint
ALTER TABLE "trade_deals" DROP CONSTRAINT "chk_trade_deals_currency";--> statement-breakpoint
ALTER TABLE "direct_costs" ALTER COLUMN "terms_version_id" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "trade_deals" ALTER COLUMN "committed_quantity" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "trade_deals" ALTER COLUMN "execution_start_date" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "trade_deals" ALTER COLUMN "execution_end_date" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "trade_deals" ALTER COLUMN "currency" DROP DEFAULT;--> statement-breakpoint
ALTER TABLE "trade_deals" ALTER COLUMN "currency" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "trade_deals" ALTER COLUMN "current_terms_version" SET DEFAULT 0;--> statement-breakpoint
ALTER TABLE "direct_costs" ADD COLUMN "contract_revision_id" text;--> statement-breakpoint
ALTER TABLE "legal_contract_revisions" ADD COLUMN "own_entity_id" text;--> statement-breakpoint
ALTER TABLE "legal_contract_revisions" ADD COLUMN "party_id" text;--> statement-breakpoint
ALTER TABLE "legal_contract_revisions" ADD COLUMN "currency" text;--> statement-breakpoint
ALTER TABLE "legal_contract_revisions" ADD COLUMN "quantity" numeric(18, 3);--> statement-breakpoint
ALTER TABLE "legal_contract_revisions" ADD COLUMN "unit_price" numeric(18, 6);--> statement-breakpoint
ALTER TABLE "legal_contract_revisions" ADD COLUMN "tax_basis" text;--> statement-breakpoint
ALTER TABLE "legal_contract_revisions" ADD COLUMN "tax_rate" numeric(5, 2);--> statement-breakpoint
ALTER TABLE "legal_contract_revisions" ADD COLUMN "price_basis" text;--> statement-breakpoint
ALTER TABLE "legal_contract_revisions" ADD COLUMN "payment_days" integer;--> statement-breakpoint
ALTER TABLE "legal_contract_revisions" ADD COLUMN "execution_start_date" date;--> statement-breakpoint
ALTER TABLE "legal_contract_revisions" ADD COLUMN "execution_end_date" date;--> statement-breakpoint
ALTER TABLE "legal_contracts" ADD COLUMN "own_entity_id" text;--> statement-breakpoint
ALTER TABLE "legal_contracts" ADD COLUMN "currency" text;--> statement-breakpoint
ALTER TABLE "legal_contracts" ADD COLUMN "quantity" numeric(18, 3);--> statement-breakpoint
ALTER TABLE "legal_contracts" ADD COLUMN "unit_price" numeric(18, 6);--> statement-breakpoint
ALTER TABLE "legal_contracts" ADD COLUMN "tax_basis" text;--> statement-breakpoint
ALTER TABLE "legal_contracts" ADD COLUMN "tax_rate" numeric(5, 2);--> statement-breakpoint
ALTER TABLE "legal_contracts" ADD COLUMN "price_basis" text;--> statement-breakpoint
ALTER TABLE "legal_contracts" ADD COLUMN "payment_days" integer;--> statement-breakpoint
ALTER TABLE "legal_contracts" ADD COLUMN "execution_start_date" date;--> statement-breakpoint
ALTER TABLE "legal_contracts" ADD COLUMN "execution_end_date" date;--> statement-breakpoint
ALTER TABLE "direct_costs" ADD CONSTRAINT "direct_costs_contract_revision_id_legal_contract_revisions_id_fk" FOREIGN KEY ("contract_revision_id") REFERENCES "public"."legal_contract_revisions"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "legal_contract_revisions" ADD CONSTRAINT "legal_contract_revisions_own_entity_id_own_entities_id_fk" FOREIGN KEY ("own_entity_id") REFERENCES "public"."own_entities"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "legal_contract_revisions" ADD CONSTRAINT "legal_contract_revisions_party_id_parties_id_fk" FOREIGN KEY ("party_id") REFERENCES "public"."parties"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "legal_contracts" ADD CONSTRAINT "legal_contracts_own_entity_id_own_entities_id_fk" FOREIGN KEY ("own_entity_id") REFERENCES "public"."own_entities"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "idx_direct_costs_contract_revision" ON "direct_costs" USING btree ("contract_revision_id");--> statement-breakpoint
CREATE INDEX "idx_legal_contracts_entity" ON "legal_contracts" USING btree ("own_entity_id");--> statement-breakpoint
ALTER TABLE "direct_costs" ADD CONSTRAINT "chk_direct_costs_owner" CHECK (("direct_costs"."terms_version_id" is not null)::int + ("direct_costs"."contract_revision_id" is not null)::int = 1);--> statement-breakpoint
ALTER TABLE "legal_contracts" ADD CONSTRAINT "chk_legal_contracts_execution_dates" CHECK ("legal_contracts"."execution_start_date" is null or "legal_contracts"."execution_end_date" is null or "legal_contracts"."execution_end_date" >= "legal_contracts"."execution_start_date");--> statement-breakpoint
ALTER TABLE "legal_contracts" ADD CONSTRAINT "chk_legal_contracts_quantity" CHECK ("legal_contracts"."quantity" is null or "legal_contracts"."quantity" > 0);--> statement-breakpoint
ALTER TABLE "legal_contracts" ADD CONSTRAINT "chk_legal_contracts_currency" CHECK ("legal_contracts"."currency" is null or "legal_contracts"."currency" in ('CNY', 'USD', 'HKD', 'EUR'));--> statement-breakpoint
ALTER TABLE "legal_contracts" ADD CONSTRAINT "chk_legal_contracts_tax_basis" CHECK ("legal_contracts"."tax_basis" is null or "legal_contracts"."tax_basis" in ('tax_inclusive', 'tax_exclusive'));--> statement-breakpoint
ALTER TABLE "legal_contracts" ADD CONSTRAINT "chk_legal_contracts_tax_rate" CHECK ("legal_contracts"."tax_rate" is null or "legal_contracts"."tax_rate" between 0 and 100);--> statement-breakpoint
ALTER TABLE "legal_contracts" ADD CONSTRAINT "chk_legal_contracts_price_basis" CHECK ("legal_contracts"."price_basis" is null or "legal_contracts"."price_basis" in ('delivered', 'ex_works'));--> statement-breakpoint
ALTER TABLE "legal_contracts" ADD CONSTRAINT "chk_legal_contracts_payment_days" CHECK ("legal_contracts"."payment_days" is null or "legal_contracts"."payment_days" between 0 and 3650);--> statement-breakpoint
ALTER TABLE "trade_deals" ADD CONSTRAINT "chk_trade_deals_quantity" CHECK ("trade_deals"."committed_quantity" is null or "trade_deals"."committed_quantity" > 0);--> statement-breakpoint
ALTER TABLE "trade_deals" ADD CONSTRAINT "chk_trade_deals_dates" CHECK ("trade_deals"."execution_start_date" is null or "trade_deals"."execution_end_date" is null or "trade_deals"."execution_end_date" >= "trade_deals"."execution_start_date");--> statement-breakpoint
ALTER TABLE "trade_deals" ADD CONSTRAINT "chk_trade_deals_currency" CHECK ("trade_deals"."currency" is null or "trade_deals"."currency" in ('CNY', 'USD', 'HKD', 'EUR'));