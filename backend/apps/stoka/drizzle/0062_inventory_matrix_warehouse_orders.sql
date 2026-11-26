CREATE TABLE IF NOT EXISTS "inventory_matrix_warehouse_orders" (
  "product_id" text NOT NULL REFERENCES "public"."products"("id") ON DELETE cascade,
  "warehouse_id" text NOT NULL REFERENCES "public"."warehouses"("id") ON DELETE cascade,
  "sort_order" integer NOT NULL,
  "updated_by" text REFERENCES "public"."users"("id"),
  "updated_at" timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT "inventory_matrix_warehouse_orders_pk" PRIMARY KEY ("product_id", "warehouse_id"),
  CONSTRAINT "chk_inventory_matrix_warehouse_orders_sort" CHECK ("sort_order" >= 0)
);--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "idx_inventory_matrix_warehouse_orders_product"
  ON "inventory_matrix_warehouse_orders" ("product_id", "sort_order", "warehouse_id");--> statement-breakpoint
/* @pg-mem-skip */
INSERT INTO "inventory_matrix_warehouse_orders" ("product_id", "warehouse_id", "sort_order")
SELECT
  ranked."product_id",
  ranked."warehouse_id",
  (ROW_NUMBER() OVER (
    PARTITION BY ranked."product_id"
    ORDER BY ranked."first_row_number" ASC NULLS LAST, ranked."warehouse_code" ASC, ranked."warehouse_id" ASC
  ) - 1)::integer AS "sort_order"
FROM (
  SELECT
    stock."product_id",
    stock."warehouse_id",
    wh."warehouse_code",
    MIN(line."row_number") AS "first_row_number"
  FROM "public"."inventories" stock
  JOIN "public"."shipment_schedule_snapshots" snap
    ON snap."id" = stock."source_snapshot_id"
   AND snap."is_current" = true
  JOIN "public"."warehouses" wh
    ON wh."id" = stock."warehouse_id"
   AND wh."status" = 'active'
  LEFT JOIN "public"."shipment_schedule_lines" line
    ON line."snapshot_id" = snap."id"
   AND line."product_id" = stock."product_id"
   AND line."target_warehouse_id" = stock."warehouse_id"
  WHERE stock."status" = 'normal'
    AND stock."update_source" IN ('web_matrix', 'feishu_sheets')
  GROUP BY stock."product_id", stock."warehouse_id", wh."warehouse_code"
) ranked
ON CONFLICT ("product_id", "warehouse_id") DO NOTHING;
