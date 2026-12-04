-- TRADA-15 / TRADA-17 Step 2.1: Contract Hierarchy, Structured Reconciliation, Multi-tier Lines & M2M Decoupling
-- Strictly additive & reversible migration.
-- Full executable DOWN procedure with pre-flight conflict checks lives in:
--   backend/apps/richer/drizzle/0044_contract_hierarchy_and_m2m.down.sql
--
-- Rollback pre-flight checks (must abort with explicit conflict list before restoring constraints):
--   1. executions where deal_id is null or differs from linked purchase/sale legal_contracts.deal_id
--   2. contract_links where deal_id differs from linked purchase/sale legal_contracts.deal_id
--   3. settlement_periods where deal_id IS NULL
--   4. (Core DB) folio.contract_products having multiple tiers per (contract_id, product_id) or tier_index > 0
--   After pre-flight passes:
--     - DROP TABLE warehouse_pool_cost_ledgers
--     - Restore settlement_periods.deal_id SET NOT NULL
--     - Restore fk_executions_purchase_contract_deal, fk_executions_sale_contract_deal
--     - Restore fk_contract_links_purchase_deal, fk_contract_links_sale_deal
--     - DROP added columns on executions, contract_lines, legal_contracts

ALTER TABLE "legal_contracts" ADD COLUMN IF NOT EXISTS "parent_contract_id" text REFERENCES "legal_contracts"("id") ON DELETE SET NULL;
--> statement-breakpoint
ALTER TABLE "legal_contracts" ADD COLUMN IF NOT EXISTS "addendum_mode" text;
--> statement-breakpoint
ALTER TABLE "legal_contracts" ADD COLUMN IF NOT EXISTS "effective_boundary_date" date;
--> statement-breakpoint
ALTER TABLE "legal_contracts" ADD COLUMN IF NOT EXISTS "settlement_cycle" text;
--> statement-breakpoint
ALTER TABLE "legal_contracts" ADD COLUMN IF NOT EXISTS "reconciliation_day" smallint;
--> statement-breakpoint
ALTER TABLE "legal_contracts" ADD COLUMN IF NOT EXISTS "reconciliation_day_secondary" smallint;
--> statement-breakpoint
ALTER TABLE "legal_contracts" ADD COLUMN IF NOT EXISTS "payment_anchor" text;
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "idx_legal_contracts_parent" ON "legal_contracts" ("parent_contract_id");
--> statement-breakpoint
ALTER TABLE "contract_lines" ADD COLUMN IF NOT EXISTS "folio_contract_product_id" text;
--> statement-breakpoint
ALTER TABLE "contract_lines" ADD COLUMN IF NOT EXISTS "tier_index" integer NOT NULL DEFAULT 0;
--> statement-breakpoint
ALTER TABLE "contract_lines" ADD COLUMN IF NOT EXISTS "tier_label" text;
--> statement-breakpoint
ALTER TABLE "contract_lines" ADD COLUMN IF NOT EXISTS "ratio_percent" numeric(7, 4);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "idx_contract_lines_folio_product" ON "contract_lines" ("folio_contract_product_id");
--> statement-breakpoint
ALTER TABLE "executions" DROP CONSTRAINT IF EXISTS "fk_executions_purchase_contract_deal";
--> statement-breakpoint
ALTER TABLE "executions" DROP CONSTRAINT IF EXISTS "fk_executions_sale_contract_deal";
--> statement-breakpoint
ALTER TABLE "executions" ADD COLUMN IF NOT EXISTS "purchase_fulfillment_role" text NOT NULL DEFAULT 'direct_fulfillment';
--> statement-breakpoint
ALTER TABLE "executions" ADD COLUMN IF NOT EXISTS "cost_source_mode" text NOT NULL DEFAULT 'contract_tier';
--> statement-breakpoint
ALTER TABLE "executions" ADD COLUMN IF NOT EXISTS "explicit_fx_rate" numeric(18, 6);
--> statement-breakpoint
ALTER TABLE "executions" ADD COLUMN IF NOT EXISTS "target_warehouse_folio_id" text;
--> statement-breakpoint
ALTER TABLE "executions" ADD COLUMN IF NOT EXISTS "frozen_purchase_payment_days" integer;
--> statement-breakpoint
ALTER TABLE "executions" ADD COLUMN IF NOT EXISTS "frozen_sale_payment_days" integer;
--> statement-breakpoint
ALTER TABLE "executions" ADD COLUMN IF NOT EXISTS "frozen_purchase_settlement_json" jsonb;
--> statement-breakpoint
ALTER TABLE "executions" ADD COLUMN IF NOT EXISTS "frozen_sale_settlement_json" jsonb;
--> statement-breakpoint
ALTER TABLE "executions" ADD COLUMN IF NOT EXISTS "frozen_purchase_unit_price" numeric(18, 6);
--> statement-breakpoint
ALTER TABLE "executions" ADD COLUMN IF NOT EXISTS "frozen_sale_unit_price" numeric(18, 6);
--> statement-breakpoint
ALTER TABLE "executions" ADD COLUMN IF NOT EXISTS "override_retroactive_addendum_id" text;
--> statement-breakpoint
ALTER TABLE "executions" ADD COLUMN IF NOT EXISTS "override_retroactive_authorized_at" timestamp with time zone;
--> statement-breakpoint
ALTER TABLE "contract_links" DROP CONSTRAINT IF EXISTS "fk_contract_links_purchase_deal";
--> statement-breakpoint
ALTER TABLE "contract_links" DROP CONSTRAINT IF EXISTS "fk_contract_links_sale_deal";
--> statement-breakpoint
ALTER TABLE "contract_links" DROP CONSTRAINT IF EXISTS "fk_contract_links_purchase_contract_deal";
--> statement-breakpoint
ALTER TABLE "contract_links" DROP CONSTRAINT IF EXISTS "fk_contract_links_sale_contract_deal";
--> statement-breakpoint
ALTER TABLE "settlement_periods" ALTER COLUMN "deal_id" DROP NOT NULL;
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "warehouse_pool_cost_ledgers" (
  "id" text PRIMARY KEY NOT NULL,
  "warehouse_folio_id" text NOT NULL,
  "product_id" text NOT NULL,
  "currency" text NOT NULL,
  "tax_basis" text NOT NULL CHECK ("tax_basis" IN ('tax_inclusive', 'tax_exclusive')),
  "event_type" text NOT NULL CHECK ("event_type" IN ('inbound_stockpile', 'outbound_consumption', 'settlement_adjustment')),
  "source_contract_id" text REFERENCES "legal_contracts"("id"),
  "source_execution_id" text REFERENCES "executions"("id"),
  "quantity" numeric(18, 3) NOT NULL,
  "unit_cost" numeric(18, 6),
  "total_cost" numeric(18, 2),
  "running_pool_qty" numeric(18, 3) NOT NULL,
  "running_mwac_unit_cost" numeric(18, 6),
  "occurred_on" date NOT NULL,
  "created_at" timestamp with time zone NOT NULL DEFAULT now()
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "idx_wh_pool_cost_ledgers_bucket"
  ON "warehouse_pool_cost_ledgers" ("warehouse_folio_id", "product_id", "currency", "tax_basis", "occurred_on", "created_at");
--> statement-breakpoint
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_namespace WHERE nspname = 'stoka')
     AND EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'richer_app') THEN
    EXECUTE 'GRANT USAGE ON SCHEMA stoka TO richer_app';
    IF to_regclass('stoka.inventories') IS NOT NULL THEN
      EXECUTE 'GRANT SELECT ON stoka.inventories TO richer_app';
    END IF;
    IF to_regclass('stoka.shipment_schedule_snapshots') IS NOT NULL THEN
      EXECUTE 'GRANT SELECT ON stoka.shipment_schedule_snapshots TO richer_app';
    END IF;
    IF to_regclass('stoka.shipment_schedule_lines') IS NOT NULL THEN
      EXECUTE 'GRANT SELECT ON stoka.shipment_schedule_lines TO richer_app';
    END IF;
    IF to_regclass('stoka.products') IS NOT NULL THEN
      EXECUTE 'GRANT SELECT ON stoka.products TO richer_app';
    END IF;
    IF to_regclass('stoka.warehouses') IS NOT NULL THEN
      EXECUTE 'GRANT SELECT ON stoka.warehouses TO richer_app';
    END IF;
    IF to_regclass('stoka.folio_source_bindings') IS NOT NULL THEN
      EXECUTE 'GRANT SELECT ON stoka.folio_source_bindings TO richer_app';
    END IF;
    IF to_regclass('stoka.actual_pickups') IS NOT NULL THEN
      EXECUTE 'GRANT SELECT ON stoka.actual_pickups TO richer_app';
    END IF;
  END IF;
END $$;
