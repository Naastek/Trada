CREATE TABLE IF NOT EXISTS "retired_model_audit" (
  "retirement_key" text NOT NULL,
  "source_table" text NOT NULL,
  "source_record_id" text NOT NULL,
  "payload" jsonb NOT NULL,
  "archived_at" timestamp with time zone DEFAULT now() NOT NULL,
  CONSTRAINT "retired_model_audit_record_unique"
    UNIQUE("retirement_key", "source_table", "source_record_id")
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "idx_retired_model_audit_source"
  ON "retired_model_audit" ("source_table", "source_record_id");
--> statement-breakpoint
-- @pg-mem-retired-inventory-model-archive
DO $retire$
BEGIN
  IF EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = 'inventories' AND column_name = 'available_qty_ton'
  ) THEN
    INSERT INTO "retired_model_audit" ("retirement_key", "source_table", "source_record_id", "payload")
    SELECT 'stoka_inventory_model_v1', 'inventories', inventory."id", to_jsonb(inventory)
    FROM "inventories" inventory
    ON CONFLICT ON CONSTRAINT "retired_model_audit_record_unique" DO NOTHING;
  END IF;

  IF EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = 'inventory_snapshots' AND column_name = 'allocated_qty_ton'
  ) THEN
    INSERT INTO "retired_model_audit" ("retirement_key", "source_table", "source_record_id", "payload")
    SELECT 'stoka_inventory_model_v1', 'inventory_snapshots', snapshot."id", to_jsonb(snapshot)
    FROM "inventory_snapshots" snapshot
    ON CONFLICT ON CONSTRAINT "retired_model_audit_record_unique" DO NOTHING;
  END IF;

  IF to_regclass('public.feishu_inventory_settings') IS NOT NULL
     AND EXISTS (
       SELECT 1 FROM information_schema.columns
       WHERE table_schema = 'public' AND table_name = 'feishu_inventory_settings' AND column_name = 'template_id'
     ) THEN
    INSERT INTO "retired_model_audit" ("retirement_key", "source_table", "source_record_id", "payload")
    SELECT 'stoka_inventory_model_v1', 'feishu_inventory_settings.template_id', settings."id", to_jsonb(settings)
    FROM "feishu_inventory_settings" settings
    WHERE settings."template_id" IS NOT NULL
    ON CONFLICT ON CONSTRAINT "retired_model_audit_record_unique" DO NOTHING;

    IF to_regclass('public.inventory_import_templates') IS NOT NULL THEN
      UPDATE "feishu_inventory_settings" settings
      SET "source_rules" = jsonb_build_object(
        'totalRowPolicy', template."total_row_policy",
        'sheetProductMappings', template."sheet_product_mappings",
        'ignoredSheetNames', template."ignored_sheet_names",
        'warehouseMappings', template."warehouse_mappings"
      )
      FROM "inventory_import_templates" template
      WHERE settings."source_rules" IS NULL
        AND settings."template_id" = template."id"
        AND template."warehouse_column" = 'B'
        AND template."quantity_column" = 'C'
        AND template."data_start_row" = 3
        AND template."quantity_unit" = 'ton';
    END IF;
  END IF;

  IF to_regclass('public.inventory_import_templates') IS NOT NULL THEN
    INSERT INTO "retired_model_audit" ("retirement_key", "source_table", "source_record_id", "payload")
    SELECT 'stoka_inventory_model_v1', 'inventory_import_templates', template."id", to_jsonb(template)
    FROM "inventory_import_templates" template
    ON CONFLICT ON CONSTRAINT "retired_model_audit_record_unique" DO NOTHING;
  END IF;

  IF to_regclass('public.inventory_import_previews') IS NOT NULL THEN
    INSERT INTO "retired_model_audit" ("retirement_key", "source_table", "source_record_id", "payload")
    SELECT 'stoka_inventory_model_v1', 'inventory_import_previews', preview."token_hash", to_jsonb(preview)
    FROM "inventory_import_previews" preview
    ON CONFLICT ON CONSTRAINT "retired_model_audit_record_unique" DO NOTHING;
  END IF;

  IF to_regclass('public.shipment_schedule_previews') IS NOT NULL THEN
    INSERT INTO "retired_model_audit" ("retirement_key", "source_table", "source_record_id", "payload")
    SELECT 'stoka_inventory_model_v1', 'shipment_schedule_previews', preview."token_hash", to_jsonb(preview)
    FROM "shipment_schedule_previews" preview
    ON CONFLICT ON CONSTRAINT "retired_model_audit_record_unique" DO NOTHING;
  END IF;

  IF to_regclass('public.feishu_inventory_previews') IS NOT NULL THEN
    INSERT INTO "retired_model_audit" ("retirement_key", "source_table", "source_record_id", "payload")
    SELECT 'stoka_inventory_model_v1', 'feishu_inventory_previews', preview."token_hash", to_jsonb(preview)
    FROM "feishu_inventory_previews" preview
    ON CONFLICT ON CONSTRAINT "retired_model_audit_record_unique" DO NOTHING;
  END IF;

  INSERT INTO "retired_model_audit" ("retirement_key", "source_table", "source_record_id", "payload")
  SELECT 'stoka_inventory_model_v1', 'parameters', parameter."key", to_jsonb(parameter)
  FROM "parameters" parameter
  WHERE parameter."key" IN (
    'safety_stock_ratio', 'planning_buffer_pct', 'arrival_delay_days',
    'customs_inspection_days', 'customs_days', 'ciq_days', 'port_to_warehouse_days',
    'shipment_delay_warn_days', 'planning_horizon_days', 'safety_stock_days',
    'shipment_delay_alert_days', 'inspection_delay_days', 'quota_period_granularity',
    'snapshot_retention_days', 'production_days', 'ocean_days', 'use_business_days_for_clearance'
  )
  ON CONFLICT ON CONSTRAINT "retired_model_audit_record_unique" DO NOTHING;

  DELETE FROM "parameters"
  WHERE "key" IN (
    'safety_stock_ratio', 'planning_buffer_pct', 'arrival_delay_days',
    'customs_inspection_days', 'customs_days', 'ciq_days', 'port_to_warehouse_days',
    'shipment_delay_warn_days', 'planning_horizon_days', 'safety_stock_days',
    'shipment_delay_alert_days', 'inspection_delay_days', 'quota_period_granularity',
    'snapshot_retention_days', 'production_days', 'ocean_days', 'use_business_days_for_clearance'
  );
END
$retire$;
--> statement-breakpoint
ALTER TABLE IF EXISTS "feishu_inventory_settings"
  DROP CONSTRAINT IF EXISTS "feishu_inventory_settings_template_id_inventory_import_templates_id_fk";
--> statement-breakpoint
DROP TABLE IF EXISTS "feishu_inventory_previews";
--> statement-breakpoint
DROP TABLE IF EXISTS "inventory_import_previews";
--> statement-breakpoint
DROP TABLE IF EXISTS "shipment_schedule_previews";
--> statement-breakpoint
DROP TABLE IF EXISTS "inventory_import_templates";
--> statement-breakpoint
ALTER TABLE IF EXISTS "feishu_inventory_settings" DROP COLUMN IF EXISTS "template_id";
--> statement-breakpoint
ALTER TABLE IF EXISTS "inventories" DROP COLUMN IF EXISTS "available_qty_ton";
--> statement-breakpoint
ALTER TABLE IF EXISTS "inventories" DROP COLUMN IF EXISTS "allocated_qty_ton";
--> statement-breakpoint
ALTER TABLE IF EXISTS "inventories" DROP COLUMN IF EXISTS "frozen_qty_ton";
--> statement-breakpoint
ALTER TABLE IF EXISTS "inventories" DROP COLUMN IF EXISTS "safety_stock_qty_ton";
--> statement-breakpoint
ALTER TABLE IF EXISTS "inventories" DROP COLUMN IF EXISTS "expiry_date";
--> statement-breakpoint
ALTER TABLE IF EXISTS "inventory_snapshots" DROP COLUMN IF EXISTS "allocated_qty_ton";
--> statement-breakpoint
ALTER TABLE IF EXISTS "inventory_snapshots" DROP COLUMN IF EXISTS "frozen_qty_ton";
--> statement-breakpoint
ALTER TABLE IF EXISTS "inventory_snapshots" DROP COLUMN IF EXISTS "safety_stock_qty_ton";
