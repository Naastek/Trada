-- Executable reversible DOWN migration for 0044_contract_hierarchy_and_m2m.sql
-- Pre-flight checks MUST pass before restoring original composite FKs and NOT NULL constraints.
-- If any data cannot fit into the pre-0044 schema, this script aborts explicitly with conflict details.

DO $$
DECLARE
  v_cross_deal_exec_count integer := 0;
  v_cross_deal_exec_samples text := '';
  v_cross_deal_link_count integer := 0;
  v_cross_deal_link_samples text := '';
  v_null_deal_sp_count integer := 0;
  v_null_deal_sp_samples text := '';
  v_multi_tier_line_count integer := 0;
  v_multi_tier_line_samples text := '';
  v_conflicts text := '';
BEGIN
  -- 1. Check executions that violate (deal_id, purchase_contract_id) or (deal_id, sale_contract_id) composite FK
  SELECT count(*), COALESCE(string_agg(id, ', '), '')
  INTO v_cross_deal_exec_count, v_cross_deal_exec_samples
  FROM (
    SELECT e.id
    FROM "executions" e
    LEFT JOIN "legal_contracts" pc ON pc.id = e.purchase_contract_id
    LEFT JOIN "legal_contracts" sc ON sc.id = e.sale_contract_id
    WHERE (e.purchase_contract_id IS NOT NULL AND (e.deal_id IS NULL OR pc.deal_id IS DISTINCT FROM e.deal_id))
       OR (e.sale_contract_id IS NOT NULL AND (e.deal_id IS NULL OR sc.deal_id IS DISTINCT FROM e.deal_id))
    LIMIT 10
  ) t;

  IF v_cross_deal_exec_count > 0 THEN
    v_conflicts := v_conflicts || format(' [cross-deal executions=%s samples=%s]', v_cross_deal_exec_count, v_cross_deal_exec_samples);
  END IF;

  -- 2. Check contract_links that violate composite FK
  SELECT count(*), COALESCE(string_agg(id, ', '), '')
  INTO v_cross_deal_link_count, v_cross_deal_link_samples
  FROM (
    SELECT cl.id
    FROM "contract_links" cl
    JOIN "legal_contracts" pc ON pc.id = cl.purchase_contract_id
    JOIN "legal_contracts" sc ON sc.id = cl.sale_contract_id
    WHERE pc.deal_id IS DISTINCT FROM cl.deal_id
       OR sc.deal_id IS DISTINCT FROM cl.deal_id
    LIMIT 10
  ) t;

  IF v_cross_deal_link_count > 0 THEN
    v_conflicts := v_conflicts || format(' [cross-deal contract_links=%s samples=%s]', v_cross_deal_link_count, v_cross_deal_link_samples);
  END IF;

  -- 3. Check settlement_periods with deal_id IS NULL
  SELECT count(*), COALESCE(string_agg(id, ', '), '')
  INTO v_null_deal_sp_count, v_null_deal_sp_samples
  FROM (
    SELECT id FROM "settlement_periods" WHERE "deal_id" IS NULL LIMIT 10
  ) t;

  IF v_null_deal_sp_count > 0 THEN
    v_conflicts := v_conflicts || format(' [null-deal settlement_periods=%s samples=%s]', v_null_deal_sp_count, v_null_deal_sp_samples);
  END IF;

  -- 4. Check contract_lines with multi-tier (>0)
  SELECT count(*), COALESCE(string_agg(id, ', '), '')
  INTO v_multi_tier_line_count, v_multi_tier_line_samples
  FROM (
    SELECT id FROM "contract_lines" WHERE COALESCE("tier_index", 0) > 0 LIMIT 10
  ) t;

  IF v_multi_tier_line_count > 0 THEN
    v_conflicts := v_conflicts || format(' [multi-tier contract_lines=%s samples=%s]', v_multi_tier_line_count, v_multi_tier_line_samples);
  END IF;

  IF v_conflicts <> '' THEN
    RAISE EXCEPTION 'ROLLBACK_CONFLICT_DETECTED: 无法回退 0044 迁移，存在旧结构无法容纳的数据:%', v_conflicts;
  END IF;
END $$;
--> statement-breakpoint
DROP INDEX IF EXISTS "idx_wh_pool_cost_ledgers_bucket";
--> statement-breakpoint
DROP TABLE IF EXISTS "warehouse_pool_cost_ledgers";
--> statement-breakpoint
ALTER TABLE "settlement_periods" ALTER COLUMN "deal_id" SET NOT NULL;
--> statement-breakpoint
ALTER TABLE "executions" ADD CONSTRAINT "fk_executions_purchase_contract_deal"
  FOREIGN KEY ("deal_id", "purchase_contract_id") REFERENCES "public"."legal_contracts"("deal_id", "id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "executions" ADD CONSTRAINT "fk_executions_sale_contract_deal"
  FOREIGN KEY ("deal_id", "sale_contract_id") REFERENCES "public"."legal_contracts"("deal_id", "id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "contract_links" ADD CONSTRAINT "fk_contract_links_purchase_deal"
  FOREIGN KEY ("deal_id", "purchase_contract_id") REFERENCES "public"."legal_contracts"("deal_id", "id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "contract_links" ADD CONSTRAINT "fk_contract_links_sale_deal"
  FOREIGN KEY ("deal_id", "sale_contract_id") REFERENCES "public"."legal_contracts"("deal_id", "id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "executions" DROP COLUMN IF EXISTS "override_retroactive_authorized_at";
--> statement-breakpoint
ALTER TABLE "executions" DROP COLUMN IF EXISTS "override_retroactive_addendum_id";
--> statement-breakpoint
ALTER TABLE "executions" DROP COLUMN IF EXISTS "frozen_sale_unit_price";
--> statement-breakpoint
ALTER TABLE "executions" DROP COLUMN IF EXISTS "frozen_purchase_unit_price";
--> statement-breakpoint
ALTER TABLE "executions" DROP COLUMN IF EXISTS "frozen_sale_settlement_json";
--> statement-breakpoint
ALTER TABLE "executions" DROP COLUMN IF EXISTS "frozen_purchase_settlement_json";
--> statement-breakpoint
ALTER TABLE "executions" DROP COLUMN IF EXISTS "frozen_sale_payment_days";
--> statement-breakpoint
ALTER TABLE "executions" DROP COLUMN IF EXISTS "frozen_purchase_payment_days";
--> statement-breakpoint
ALTER TABLE "executions" DROP COLUMN IF EXISTS "target_warehouse_folio_id";
--> statement-breakpoint
ALTER TABLE "executions" DROP COLUMN IF EXISTS "explicit_fx_rate";
--> statement-breakpoint
ALTER TABLE "executions" DROP COLUMN IF EXISTS "cost_source_mode";
--> statement-breakpoint
ALTER TABLE "executions" DROP COLUMN IF EXISTS "purchase_fulfillment_role";
--> statement-breakpoint
DROP INDEX IF EXISTS "idx_contract_lines_folio_product";
--> statement-breakpoint
ALTER TABLE "contract_lines" DROP COLUMN IF EXISTS "ratio_percent";
--> statement-breakpoint
ALTER TABLE "contract_lines" DROP COLUMN IF EXISTS "tier_label";
--> statement-breakpoint
ALTER TABLE "contract_lines" DROP COLUMN IF EXISTS "tier_index";
--> statement-breakpoint
ALTER TABLE "contract_lines" DROP COLUMN IF EXISTS "folio_contract_product_id";
--> statement-breakpoint
DROP INDEX IF EXISTS "idx_legal_contracts_parent";
--> statement-breakpoint
ALTER TABLE "legal_contracts" DROP COLUMN IF EXISTS "payment_anchor";
--> statement-breakpoint
ALTER TABLE "legal_contracts" DROP COLUMN IF EXISTS "reconciliation_day_secondary";
--> statement-breakpoint
ALTER TABLE "legal_contracts" DROP COLUMN IF EXISTS "reconciliation_day";
--> statement-breakpoint
ALTER TABLE "legal_contracts" DROP COLUMN IF EXISTS "settlement_cycle";
--> statement-breakpoint
ALTER TABLE "legal_contracts" DROP COLUMN IF EXISTS "effective_boundary_date";
--> statement-breakpoint
ALTER TABLE "legal_contracts" DROP COLUMN IF EXISTS "addendum_mode";
--> statement-breakpoint
ALTER TABLE "legal_contracts" DROP COLUMN IF EXISTS "parent_contract_id";
