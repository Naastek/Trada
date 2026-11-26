CREATE TABLE IF NOT EXISTS "planning_product_settings" (
  "product_id" text PRIMARY KEY REFERENCES "public"."products"("id") ON DELETE cascade,
  "sort_order" integer NOT NULL,
  "updated_by" text REFERENCES "public"."users"("id"),
  "updated_at" timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT "chk_planning_product_settings_sort" CHECK ("sort_order" >= 0)
);--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "idx_planning_product_settings_sort"
  ON "planning_product_settings" ("sort_order", "product_id");--> statement-breakpoint
/* @pg-mem-skip */
INSERT INTO "planning_product_settings" ("product_id", "sort_order")
SELECT
  active_products."product_id",
  (ROW_NUMBER() OVER (ORDER BY active_products."product_code" ASC, active_products."product_id" ASC) - 1)::integer AS "sort_order"
FROM (
  SELECT DISTINCT p."id" AS "product_id", p."product_code"
  FROM "public"."products" p
  WHERE p."status" = 'active'
    AND p."box_weight_kg" IS NOT NULL
    AND (
      EXISTS (
        SELECT 1
        FROM "public"."inventories" inv
        JOIN "public"."shipment_schedule_snapshots" snap
          ON snap."id" = inv."source_snapshot_id"
         AND snap."is_current" = true
        WHERE inv."product_id" = p."id"
          AND inv."status" = 'normal'
          AND inv."update_source" IN ('web_matrix', 'feishu_sheets')
      )
      OR EXISTS (
        SELECT 1
        FROM "public"."shipment_schedule_lines" line
        JOIN "public"."shipment_schedule_snapshots" snap
          ON snap."id" = line."snapshot_id"
         AND snap."is_current" = true
        WHERE line."product_id" = p."id"
      )
      OR EXISTS (
        SELECT 1
        FROM "public"."inventory_matrix_warehouse_orders" ord
        WHERE ord."product_id" = p."id"
      )
    )
) active_products
ON CONFLICT ("product_id") DO NOTHING;
