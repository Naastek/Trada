CREATE INDEX IF NOT EXISTS idx_calculation_runs_created_at_desc
  ON calculation_runs (created_at DESC, id DESC);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS idx_customer_plans_active_start_window
  ON customer_plans (plan_start_date, plan_end_date, product_id, customer_id, id)
  WHERE status = 'active';
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS idx_actual_pickups_posted_product_wh_date
  ON actual_pickups (product_id, warehouse_id, outbound_date)
  WHERE status = 'posted';
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS idx_shipments_active_available_date_product_wh
  ON shipments ((coalesce(expected_warehouse_date, expected_available_date)), product_id, target_warehouse_id)
  WHERE status NOT IN ('cancelled', 'deleted');
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS idx_inventories_normal_product_wh
  ON inventories (product_id, warehouse_id)
  WHERE status = 'normal';
