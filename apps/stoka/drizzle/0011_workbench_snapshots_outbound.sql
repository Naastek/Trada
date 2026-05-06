CREATE TABLE IF NOT EXISTS "plan_snapshots" (
  "id" text PRIMARY KEY,
  "calculation_run_id" text NOT NULL REFERENCES "calculation_runs"("id"),
  "created_at" timestamptz NOT NULL DEFAULT now(),
  "summary_json" jsonb NOT NULL,
  "pinned" boolean NOT NULL DEFAULT false
);--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "idx_plan_snapshots_created_at"
  ON "plan_snapshots" ("created_at" DESC);--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "idx_plan_snapshots_pinned"
  ON "plan_snapshots" ("pinned", "created_at" DESC);--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "outbound_logs" (
  "id" text PRIMARY KEY,
  "customer_id" text NOT NULL REFERENCES "customers"("id"),
  "dc_id" text NOT NULL REFERENCES "customer_dcs"("id"),
  "warehouse_id" text NOT NULL REFERENCES "warehouses"("id"),
  "product_id" text NOT NULL REFERENCES "products"("id"),
  "inventory_id" text NOT NULL REFERENCES "inventories"("id"),
  "demand_id" text NOT NULL REFERENCES "demand_plans"("id"),
  "quantity_ton" numeric(12,3) NOT NULL,
  "pickup_date" date NOT NULL,
  "status" text NOT NULL DEFAULT 'posted',
  "created_by" text REFERENCES "users"("id"),
  "created_at" timestamptz NOT NULL DEFAULT now(),
  "undone_by" text REFERENCES "users"("id"),
  "undone_at" timestamptz,
  "remark" text,
  FOREIGN KEY ("customer_id", "dc_id") REFERENCES "customer_dcs"("customer_id", "id")
);--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "idx_outbound_logs_lookup"
  ON "outbound_logs" ("customer_id", "dc_id", "product_id", "pickup_date" DESC);--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "idx_outbound_logs_created_by"
  ON "outbound_logs" ("created_by", "created_at" DESC);
--> statement-breakpoint
INSERT INTO "parameters" ("key", "value_json", "label", "category")
VALUES ('snapshot_retention_days', '180'::jsonb, '计划快照保留天数', 'system')
ON CONFLICT ("key") DO NOTHING;
