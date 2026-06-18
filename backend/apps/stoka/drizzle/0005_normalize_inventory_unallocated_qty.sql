UPDATE "inventories"
SET "frozen_qty_ton" = 0,
    "available_qty_ton" = "on_hand_qty_ton" - "allocated_qty_ton" - "safety_stock_qty_ton",
    "updated_at" = now(),
    "update_time" = now();
