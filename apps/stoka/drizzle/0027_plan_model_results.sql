ALTER TABLE "allocations" ADD COLUMN IF NOT EXISTS "plan_model" text NOT NULL DEFAULT 'iso_week_linear';--> statement-breakpoint
ALTER TABLE "shortages" ADD COLUMN IF NOT EXISTS "plan_model" text NOT NULL DEFAULT 'iso_week_linear';--> statement-breakpoint
ALTER TABLE "alerts" ADD COLUMN IF NOT EXISTS "plan_model" text NOT NULL DEFAULT 'iso_week_linear';--> statement-breakpoint
ALTER TABLE "warehouse_replenishment_requirements" ADD COLUMN IF NOT EXISTS "plan_model" text NOT NULL DEFAULT 'iso_week_linear';--> statement-breakpoint
ALTER TABLE "coverage_period_cells" ADD COLUMN IF NOT EXISTS "plan_model" text NOT NULL DEFAULT 'iso_week_linear';--> statement-breakpoint
ALTER TABLE "user_preferences" ADD COLUMN IF NOT EXISTS "default_plan_model" text NOT NULL DEFAULT 'iso_week_linear';--> statement-breakpoint
ALTER TABLE "warehouse_replenishment_requirements" DROP CONSTRAINT IF EXISTS "warehouse_replenishment_requirements_customer_id_warehouse_id_product_id_period_start_unique";--> statement-breakpoint
ALTER TABLE "warehouse_replenishment_requirements" DROP CONSTRAINT IF EXISTS "warehouse_replenishment_requirements_customer_id_warehouse_id_product_id_period_start_key";--> statement-breakpoint
ALTER TABLE "warehouse_replenishment_requirements" DROP CONSTRAINT IF EXISTS "warehouse_replenishment_requirements_pkey";--> statement-breakpoint
ALTER TABLE "coverage_period_cells" DROP CONSTRAINT IF EXISTS "coverage_period_cells_calculation_run_id_period_key_lens_row_key_unique";--> statement-breakpoint
ALTER TABLE "coverage_period_cells" DROP CONSTRAINT IF EXISTS "coverage_period_cells_calculation_run_id_period_key_lens_row_key_key";--> statement-breakpoint
ALTER TABLE "coverage_period_cells" DROP CONSTRAINT IF EXISTS "coverage_period_cells_calculation_run_id_period_key_lens_row_ke";--> statement-breakpoint
ALTER TABLE "coverage_period_cells" DROP CONSTRAINT IF EXISTS "coverage_period_cells_pkey";--> statement-breakpoint
ALTER TABLE "warehouse_replenishment_requirements" ADD CONSTRAINT "warehouse_replenishment_requirements_pkey" PRIMARY KEY ("id");--> statement-breakpoint
ALTER TABLE "coverage_period_cells" ADD CONSTRAINT "coverage_period_cells_pkey" PRIMARY KEY ("id");--> statement-breakpoint
ALTER TABLE "warehouse_replenishment_requirements" ADD CONSTRAINT "warehouse_replenishment_requirements_plan_model_customer_warehouse_product_period_unique"
  UNIQUE ("plan_model", "customer_id", "warehouse_id", "product_id", "period_start");--> statement-breakpoint
ALTER TABLE "coverage_period_cells" ADD CONSTRAINT "coverage_period_cells_run_model_period_lens_row_unique"
  UNIQUE ("calculation_run_id", "plan_model", "period_key", "lens", "row_key");
