ALTER TABLE "shipments" ADD COLUMN IF NOT EXISTS "arrival_delay_days" integer NOT NULL DEFAULT 0;--> statement-breakpoint
ALTER TABLE "shipments" ADD COLUMN IF NOT EXISTS "customs_inspection_days" integer NOT NULL DEFAULT 0;--> statement-breakpoint
ALTER TABLE "shipments" ADD COLUMN IF NOT EXISTS "expected_customs_inspection_complete_date" date;--> statement-breakpoint
UPDATE "shipments"
SET "expected_customs_inspection_complete_date" = COALESCE(
  "expected_customs_inspection_complete_date",
  "expected_customs_complete_date",
  "expected_ciq_certification_date",
  "expected_warehouse_date",
  "expected_available_date"
)
WHERE "expected_customs_inspection_complete_date" IS NULL;--> statement-breakpoint
INSERT INTO "parameters" ("key", "value_json", "label", "category")
VALUES
  ('arrival_delay_days', '0'::jsonb, '可能延迟到港天数', 'time'),
  ('customs_inspection_days', '0'::jsonb, '海关抽检查验天数', 'time')
ON CONFLICT ("key") DO UPDATE
SET "label" = EXCLUDED."label",
    "category" = EXCLUDED."category";
