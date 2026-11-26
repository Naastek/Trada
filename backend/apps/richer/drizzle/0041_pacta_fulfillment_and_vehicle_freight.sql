ALTER TABLE "legal_contracts" ADD COLUMN IF NOT EXISTS "quota_deduction_basis" text NOT NULL DEFAULT 'auto_direction';
--> statement-breakpoint
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = '"legal_contracts"'::regclass AND conname = 'chk_legal_contracts_quota_deduction_basis') THEN
    ALTER TABLE "legal_contracts" ADD CONSTRAINT "chk_legal_contracts_quota_deduction_basis" CHECK ("quota_deduction_basis" in ('auto_direction', 'outbound', 'received'));
  END IF;
END $$;
--> statement-breakpoint
ALTER TABLE "executions" ALTER COLUMN "deal_id" DROP NOT NULL;
--> statement-breakpoint
ALTER TABLE "executions" ADD COLUMN IF NOT EXISTS "pacta_sync_key" text;
--> statement-breakpoint
ALTER TABLE "executions" ADD COLUMN IF NOT EXISTS "pacta_fulfillment_line_id" text;
--> statement-breakpoint
ALTER TABLE "executions" ADD COLUMN IF NOT EXISTS "pacta_purchase_allocation_id" text;
--> statement-breakpoint
ALTER TABLE "executions" ADD COLUMN IF NOT EXISTS "pacta_sale_allocation_id" text;
--> statement-breakpoint
ALTER TABLE "executions" ADD COLUMN IF NOT EXISTS "pacta_vehicle_group_id" text;
--> statement-breakpoint
ALTER TABLE "executions" ADD COLUMN IF NOT EXISTS "pacta_batch_code" text;
--> statement-breakpoint
ALTER TABLE "executions" ADD COLUMN IF NOT EXISTS "pacta_vehicle_group_code" text;
--> statement-breakpoint
ALTER TABLE "executions" ADD COLUMN IF NOT EXISTS "product_id" text REFERENCES "products"("id");
--> statement-breakpoint
ALTER TABLE "executions" ADD COLUMN IF NOT EXISTS "purchase_contract_line_id" text REFERENCES "contract_lines"("id");
--> statement-breakpoint
ALTER TABLE "executions" ADD COLUMN IF NOT EXISTS "sale_contract_line_id" text REFERENCES "contract_lines"("id");
--> statement-breakpoint
ALTER TABLE "executions" ADD COLUMN IF NOT EXISTS "ordered_quantity" numeric(18, 3);
--> statement-breakpoint
ALTER TABLE "executions" ADD COLUMN IF NOT EXISTS "pickup_quantity" numeric(18, 3);
--> statement-breakpoint
ALTER TABLE "executions" ADD COLUMN IF NOT EXISTS "received_quantity" numeric(18, 3);
--> statement-breakpoint
ALTER TABLE "executions" ADD COLUMN IF NOT EXISTS "quantity_unit" text;
--> statement-breakpoint
ALTER TABLE "executions" ADD COLUMN IF NOT EXISTS "unit_weight_kg" numeric(18, 4);
--> statement-breakpoint
ALTER TABLE "executions" ADD COLUMN IF NOT EXISTS "settlement_qty_status" text;
--> statement-breakpoint
ALTER TABLE "executions" ADD COLUMN IF NOT EXISTS "pickup_date" date;
--> statement-breakpoint
ALTER TABLE "executions" ADD COLUMN IF NOT EXISTS "arrival_date" date;
--> statement-breakpoint
ALTER TABLE "executions" ADD COLUMN IF NOT EXISTS "actual_received_date" date;
--> statement-breakpoint
ALTER TABLE "executions" ADD COLUMN IF NOT EXISTS "variance_quantity" numeric(18, 3);
--> statement-breakpoint
ALTER TABLE "executions" ADD COLUMN IF NOT EXISTS "variance_reason" text;
--> statement-breakpoint
ALTER TABLE "executions" ADD COLUMN IF NOT EXISTS "variance_resolved_amount_item_id" text;
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "uq_executions_pacta_sync_key" ON "executions" ("pacta_sync_key") WHERE "pacta_sync_key" is not null;
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "idx_executions_pacta_line" ON "executions" ("pacta_fulfillment_line_id");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "idx_executions_pacta_vehicle_group" ON "executions" ("pacta_vehicle_group_id");
--> statement-breakpoint
ALTER TABLE "executions" DROP CONSTRAINT IF EXISTS "chk_executions_source";
--> statement-breakpoint
ALTER TABLE "executions" ADD CONSTRAINT "chk_executions_source" CHECK (("terms_version_id" is not null and "purchase_contract_id" is null and "sale_contract_id" is null and "purchase_contract_revision_id" is null and "sale_contract_revision_id" is null) or ("terms_version_id" is null and "purchase_contract_id" is not null and "sale_contract_id" is not null and "purchase_contract_revision_id" is not null and "sale_contract_revision_id" is not null) or ("pacta_fulfillment_line_id" is not null and ("purchase_contract_id" is not null or "sale_contract_id" is not null)));
--> statement-breakpoint
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = '"executions"'::regclass AND conname = 'chk_executions_settlement_qty_status') THEN
    ALTER TABLE "executions" ADD CONSTRAINT "chk_executions_settlement_qty_status" CHECK ("settlement_qty_status" is null or "settlement_qty_status" in ('estimated_in_transit', 'actual_received'));
  END IF;
END $$;
--> statement-breakpoint
ALTER TABLE "freight_orders" ADD COLUMN IF NOT EXISTS "currency" text NOT NULL DEFAULT 'CNY';
--> statement-breakpoint
ALTER TABLE "freight_orders" ADD COLUMN IF NOT EXISTS "expected_payment_date" date;
--> statement-breakpoint
ALTER TABLE "freight_orders" ADD COLUMN IF NOT EXISTS "allocation_basis" text NOT NULL DEFAULT 'quantity';
--> statement-breakpoint
ALTER TABLE "freight_orders" ADD COLUMN IF NOT EXISTS "pacta_vehicle_group_id" text;
--> statement-breakpoint
ALTER TABLE "freight_orders" ADD COLUMN IF NOT EXISTS "pacta_vehicle_group_code" text;
--> statement-breakpoint
ALTER TABLE "freight_orders" ADD COLUMN IF NOT EXISTS "gross_vehicle_amount" numeric(18, 2);
--> statement-breakpoint
ALTER TABLE "freight_orders" ADD COLUMN IF NOT EXISTS "external_shared_tonnage" numeric(12, 3);
--> statement-breakpoint
ALTER TABLE "freight_orders" ADD COLUMN IF NOT EXISTS "external_shared_amount" numeric(18, 2);
--> statement-breakpoint
ALTER TABLE "freight_orders" ADD COLUMN IF NOT EXISTS "external_tonnage_note" text;
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "idx_freight_orders_pacta_vehicle_group" ON "freight_orders" ("pacta_vehicle_group_id");
--> statement-breakpoint
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = '"freight_orders"'::regclass AND conname = 'chk_freight_orders_currency') THEN
    ALTER TABLE "freight_orders" ADD CONSTRAINT "chk_freight_orders_currency" CHECK ("currency" in ('CNY', 'USD', 'HKD', 'EUR'));
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = '"freight_orders"'::regclass AND conname = 'chk_freight_orders_allocation_basis') THEN
    ALTER TABLE "freight_orders" ADD CONSTRAINT "chk_freight_orders_allocation_basis" CHECK ("allocation_basis" in ('quantity', 'received_tonnage', 'dispatched_tonnage'));
  END IF;
END $$;
--> statement-breakpoint
ALTER TABLE "freight_allocations" ADD COLUMN IF NOT EXISTS "weight_value" numeric(18, 4);
--> statement-breakpoint
ALTER TABLE "freight_allocations" DROP CONSTRAINT IF EXISTS "chk_freight_allocations_basis";
--> statement-breakpoint
ALTER TABLE "freight_allocations" ADD CONSTRAINT "chk_freight_allocations_basis" CHECK ("basis" in ('quantity', 'received_tonnage', 'dispatched_tonnage'));
