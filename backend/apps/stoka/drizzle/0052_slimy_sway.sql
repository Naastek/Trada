CREATE TABLE IF NOT EXISTS "plan_analysis_month_baselines" (
  "month" date NOT NULL,
  "state" text NOT NULL,
  "source_key" text NOT NULL,
  "captured_business_date" date NOT NULL,
  "captured_at" timestamp with time zone DEFAULT now() NOT NULL,
  "frozen_at" timestamp with time zone,
  "row_count" integer NOT NULL,
  "rows_json" jsonb DEFAULT '[]'::jsonb NOT NULL,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  "updated_at" timestamp with time zone DEFAULT now() NOT NULL,
  CONSTRAINT "plan_analysis_month_baselines_state_check"
    CHECK ("plan_analysis_month_baselines"."state" in ('candidate', 'frozen')),
  CONSTRAINT "plan_analysis_month_baselines_month_start_check"
    CHECK (extract(day from "plan_analysis_month_baselines"."month") = 1),
  CONSTRAINT "plan_analysis_month_baselines_row_count_check"
    CHECK ("plan_analysis_month_baselines"."row_count" >= 0),
  CONSTRAINT "plan_analysis_month_baselines_pk"
    PRIMARY KEY ("month", "source_key")
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "idx_plan_analysis_month_baselines_state_month"
  ON "plan_analysis_month_baselines" ("state", "month");
--> statement-breakpoint
-- @pg-mem-retired-plan-buffer-archive
DO $retire$
BEGIN
  IF EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = 'public'
      AND table_name = 'customer_plans'
      AND column_name = 'planning_buffer_pct'
  ) THEN
    INSERT INTO "retired_model_audit"
      ("retirement_key", "source_table", "source_record_id", "payload")
    SELECT
      'stoka_plan_buffer_model_v1',
      'customer_plans.retired_buffer_fields',
      plan."id",
      to_jsonb(plan)
    FROM "customer_plans" plan
    ON CONFLICT ON CONSTRAINT "retired_model_audit_record_unique" DO NOTHING;
  END IF;

  IF EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = 'public'
      AND table_name = 'customer_plan_splits'
      AND column_name = 'buffered_qty_ton'
  ) THEN
    INSERT INTO "retired_model_audit"
      ("retirement_key", "source_table", "source_record_id", "payload")
    SELECT
      'stoka_plan_buffer_model_v1',
      'customer_plan_splits.retired_buffer_fields',
      split."id",
      to_jsonb(split)
    FROM "customer_plan_splits" split
    ON CONFLICT ON CONSTRAINT "retired_model_audit_record_unique" DO NOTHING;
  END IF;
END
$retire$;
--> statement-breakpoint
ALTER TABLE IF EXISTS "customer_plan_splits" DROP COLUMN IF EXISTS "buffered_qty_ton";
--> statement-breakpoint
ALTER TABLE IF EXISTS "customer_plan_splits" DROP COLUMN IF EXISTS "buffered_box_qty";
--> statement-breakpoint
ALTER TABLE IF EXISTS "customer_plan_splits" DROP COLUMN IF EXISTS "buffer_extra_qty_ton";
--> statement-breakpoint
ALTER TABLE IF EXISTS "customer_plans" DROP COLUMN IF EXISTS "planning_buffer_pct";
--> statement-breakpoint
ALTER TABLE IF EXISTS "customer_plans" DROP COLUMN IF EXISTS "total_buffered_qty_ton";
--> statement-breakpoint
ALTER TABLE IF EXISTS "customer_plans" DROP COLUMN IF EXISTS "total_buffer_extra_qty_ton";
