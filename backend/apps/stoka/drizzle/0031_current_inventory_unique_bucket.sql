-- Pre-check before running in production:
--   1. Take a PostgreSQL backup before applying this migration.
--   2. Inspect duplicate current buckets:
--      select warehouse_id, product_id, count(*), sum(on_hand_qty_ton) as on_hand_qty_ton
--      from inventories
--      where status = 'normal'
--      group by warehouse_id, product_id
--      having count(*) > 1;
-- Rollback:
--   drop index if exists idx_inventories_current_wh_product_unique;
--   The dedupe is intentionally not auto-reversible. Non-surviving rows are retained with
--   status = 'deduped'; restore the pre-migration backup if exact prior current-row shape is required.
DROP TABLE IF EXISTS __stoka_current_inventory_dedupe;--> statement-breakpoint
CREATE TABLE __stoka_current_inventory_dedupe (
  warehouse_id text not null,
  product_id text not null,
  survivor_id text not null,
  total_on_hand_qty_ton numeric(12,3) not null,
  total_allocated_qty_ton numeric(12,3) not null,
  total_frozen_qty_ton numeric(12,3) not null,
  total_safety_stock_qty_ton numeric(12,3) not null
);--> statement-breakpoint
INSERT INTO __stoka_current_inventory_dedupe (
  warehouse_id,
  product_id,
  survivor_id,
  total_on_hand_qty_ton,
  total_allocated_qty_ton,
  total_frozen_qty_ton,
  total_safety_stock_qty_ton
)
SELECT
  totals.warehouse_id,
  totals.product_id,
  survivor.id,
  totals.total_on_hand_qty_ton,
  totals.total_allocated_qty_ton,
  totals.total_frozen_qty_ton,
  totals.total_safety_stock_qty_ton
FROM (
  SELECT
    warehouse_id,
    product_id,
    sum(on_hand_qty_ton) AS total_on_hand_qty_ton,
    sum(allocated_qty_ton) AS total_allocated_qty_ton,
    sum(frozen_qty_ton) AS total_frozen_qty_ton,
    sum(safety_stock_qty_ton) AS total_safety_stock_qty_ton,
    count(*) AS duplicate_count
  FROM inventories
  WHERE status = 'normal'
  GROUP BY warehouse_id, product_id
) totals
JOIN (
  SELECT DISTINCT ON (warehouse_id, product_id)
    warehouse_id,
    product_id,
    id
  FROM inventories
  WHERE status = 'normal'
  ORDER BY warehouse_id, product_id, update_time DESC, created_at DESC, id DESC
) survivor
  ON survivor.warehouse_id = totals.warehouse_id
 AND survivor.product_id = totals.product_id
WHERE totals.duplicate_count > 1;--> statement-breakpoint
UPDATE inventories
SET on_hand_qty_ton = dedupe.total_on_hand_qty_ton,
    allocated_qty_ton = dedupe.total_allocated_qty_ton,
    frozen_qty_ton = dedupe.total_frozen_qty_ton,
    safety_stock_qty_ton = dedupe.total_safety_stock_qty_ton,
    available_qty_ton = greatest(
      dedupe.total_on_hand_qty_ton - dedupe.total_allocated_qty_ton - dedupe.total_frozen_qty_ton,
      0
    ),
    update_source = 'dedupe_current_bucket',
    update_time = now(),
    updated_at = now()
FROM __stoka_current_inventory_dedupe dedupe
WHERE inventories.id = dedupe.survivor_id;--> statement-breakpoint
UPDATE inventories
SET status = 'deduped',
    update_source = 'dedupe_current_bucket',
    update_time = now(),
    updated_at = now()
FROM __stoka_current_inventory_dedupe dedupe
WHERE inventories.status = 'normal'
  AND inventories.warehouse_id = dedupe.warehouse_id
  AND inventories.product_id = dedupe.product_id
  AND inventories.id <> dedupe.survivor_id;--> statement-breakpoint
DROP TABLE __stoka_current_inventory_dedupe;--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS idx_inventories_current_wh_product_unique
  ON inventories (warehouse_id, product_id)
  WHERE status = 'normal';
